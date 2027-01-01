import argparse
import base64
import hashlib
import http.client
import io
import json
import os
import re
import secrets
import select
import socket
import socketserver
import subprocess
import threading
import time
from pathlib import Path

import psutil


def limit_cpu(slot, count, threads):
    total = psutil.cpu_count() or 1
    if not 1 <= slot <= count <= 3 or threads < 1 or count * threads > total // 2:
        raise ValueError("Invalid review CPU budget")
    cpus = list(range(total - threads * slot, total - threads * (slot - 1)))
    proc = psutil.Process()
    if not set(cpus).issubset(proc.cpu_affinity()):
        raise ValueError("Review CPU set unavailable")
    proc.cpu_affinity(cpus)
    for name in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
        os.environ[name] = "1"
    return cpus


MODEL_FILES = {
    "Sing-Guard-0.8b-Q8_0.gguf": "a7a3cbf6c3560cea472b3bd59b59daab8c9b376616d3961ea0ccb744ced6e26f",
    "mmproj-Sing-Guard-0.8b-Q8_0.gguf": "2e938e2311127e50ac8642325eafe5e76ed0c4611535474e04a68aa18f17bdcc",
    "Xiaomi-OCR-0-Q8_0.gguf": "ceb5897cb250056f8a0b09b733692c2bc4b48f1fed580778c54311b8db3b4eac",
    "mmproj-Xiaomi-OCR-0-F16.gguf": "cd6a69a6fd4c36dbc5ca56bd1a5b9cfca3deb2043e645e95b8491e2fc0f29659",
}


def verify_weights(directory):
    for name, digest in MODEL_FILES.items():
        checksum = hashlib.sha256()
        with (directory / name).open("rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                checksum.update(block)
        if not secrets.compare_digest(checksum.hexdigest(), digest):
            raise ValueError("Model checksum mismatch")


class Model:
    def __init__(self, root, name, projector, threads, port):
        self.port = port
        self.token = secrets.token_hex(32)
        directory = root / "llama"
        executable = directory / ("llama-server.exe" if os.name == "nt" else "llama-server")
        params = [
            str(executable), "-m", str(root / "models" / name),
            "--mmproj", str(root / "models" / projector),
            "--host", "127.0.0.1", "--port", str(port),
            "--no-webui", "--no-warmup", "-ngl", "0", "--no-mmproj-offload",
            "-t", str(threads), "-tb", str(threads), "-np", "1", "-c", "4096",
            "--threads-http", "2", "--image-max-tokens", "512", "--jinja",
            "--reasoning-format", "none", "--log-disable",
        ]
        env = dict(os.environ, LLAMA_API_KEY=self.token, LD_LIBRARY_PATH=str(directory))
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", port))
        self.proc = subprocess.Popen(params, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
        try:
            for _ in range(240):
                if self.proc.poll() is not None:
                    raise RuntimeError("Model startup failed: " + name)
                try:
                    if self.request("/health", None, 2).get("status") == "ok" and self.request("/v1/models", None, 2).get("data"):
                        return
                except (OSError, RuntimeError, http.client.HTTPException):
                    pass
                time.sleep(0.25)
            raise TimeoutError("Model startup timeout")
        except BaseException:
            self.close()
            raise

    def request(self, path, body, timeout):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        try:
            headers = {"Content-Type": "application/json", "Authorization": "Bearer " + self.token}
            connection.request("POST" if body else "GET", path, json.dumps(body) if body else None, headers)
            response = connection.getresponse()
            if response.status != 200:
                raise RuntimeError("Model HTTP " + str(response.status))
            return json.loads(response.read(65536))
        finally:
            connection.close()

    def infer(self, image, prompt, limit, **options):
        content = [{"type": "image_url", "image_url": {"url": image}}]
        if prompt:
            content.append({"type": "text", "text": prompt})
        result = self.request("/v1/chat/completions", {
            "messages": [{"role": "user", "content": content}],
            "chat_template_kwargs": {"enable_thinking": False, **options},
            "temperature": 0, "seed": 17, "max_tokens": limit,
            "stream": False, "cache_prompt": True,
        }, 55)["choices"][0]
        message = result["message"]["content"]
        if not isinstance(message, str) or result["finish_reason"] != "stop":
            raise ValueError("Incomplete inference")
        return re.sub(r"^\s*<think>\s*</think>\s*", "", message).strip()

    def close(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()


class Exposure:
    limits = {2: 0.70, 3: 0.57, 4: 0.52, 6: 0.55, 14: 0.52}

    def __init__(self, threads):
        import importlib.util
        import numpy as np
        import onnxruntime as ort
        model = Path(importlib.util.find_spec("nudenet").origin).with_name("320n.onnx")
        if hashlib.sha256(model.read_bytes()).hexdigest() != "c15d8273adad2d0a92f014cc69ab2d6c311a06777a55545f2c4eb46f51911f0f":
            raise ValueError("NudeNet checksum mismatch")
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
        self.input = self.session.get_inputs()[0].name
        self.np = np

    def matches(self, image):
        from PIL import Image, ImageOps
        thumb = ImageOps.contain(image, (320, 320), Image.Resampling.BILINEAR)
        frame = Image.new("RGB", (320, 320))
        frame.paste(thumb)
        data = self.np.asarray(frame, dtype=self.np.float32).transpose(2, 0, 1)[None] / 255
        scores = self.session.run(None, {self.input: data})[0][0, 4:]
        if scores.shape[0] != 18 or not self.np.isfinite(scores).all():
            raise ValueError("Bad detection result")
        return any(float(scores[i].max()) >= threshold for i, threshold in self.limits.items())


def encode(data, mime):
    return "data:image/" + mime + ";base64," + base64.b64encode(data).decode("ascii")


def prepare(data, kind="avatar"):
    from PIL import Image, ImageOps
    match = re.fullmatch(r"data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)", data)
    if not match:
        raise ValueError("Invalid encoding")
    raw = base64.b64decode(match[2], validate=True)
    if kind == "feedback":
        if match[1] != "jpeg" or not 16 <= len(raw) < 5_000_000:
            raise ValueError("Invalid feedback image")
        with Image.open(io.BytesIO(raw), formats=["JPEG"]) as source:
            if max(source.size) > 4096 or source.width * source.height > 8_388_608 or min(source.size) < 1:
                raise ValueError("Invalid feedback dimensions")
            flat = ImageOps.exif_transpose(source).convert("RGB")
        for quality in (92, 85, 76, 64):
            stream = io.BytesIO()
            flat.save(stream, format="JPEG", quality=quality, optimize=True)
            if stream.tell() < 5_000_000:
                with Image.open(io.BytesIO(stream.getvalue())) as normalized:
                    return normalized.convert("RGB"), encode(stream.getvalue(), "jpeg")
        raise ValueError("Cannot normalize feedback image")
    icon = kind == "layout_icon"
    if not 16 <= len(raw) <= (98304 if icon else 65536):
        raise ValueError("Invalid length")
    with Image.open(io.BytesIO(raw), formats=["JPEG", "PNG", "WEBP"]) as source:
        if source.format.lower() != match[1] or getattr(source, "is_animated", False):
            raise ValueError("Unsupported image")
        if icon and (source.format != "PNG" or max(source.size) > 128):
            raise ValueError("Invalid icon")
        if max(source.size) > 2048 or source.width * source.height > 2097152 or min(source.size) < 8:
            raise ValueError("Invalid size")
        pixels = ImageOps.exif_transpose(source).convert("RGBA")
        pixels.thumbnail((512, 512), Image.Resampling.LANCZOS)
        has_alpha = pixels.getchannel("A").getextrema()[0] < 255
        flat = Image.new("RGB", pixels.size, "white")
        flat.paste(pixels, mask=pixels.getchannel("A"))
    if kind == "avatar" and has_alpha:
        stream = io.BytesIO()
        pixels.save(stream, format="PNG", optimize=True)
        if stream.tell() <= 65536:
            return flat, encode(stream.getvalue(), "png")
    formats = [("PNG", 100)] if icon else [("PNG", 100), ("JPEG", 93), ("JPEG", 85), ("JPEG", 74), ("JPEG", 58)]
    for fmt, quality in formats:
        stream = io.BytesIO()
        flat.save(stream, format=fmt, quality=quality, optimize=True)
        if stream.tell() <= 65536:
            break
    else:
        raise ValueError("Cannot normalize")
    with Image.open(io.BytesIO(stream.getvalue())) as normalized:
        image = normalized.convert("RGB")
    return image, encode(stream.getvalue(), fmt.lower())


def visual_input(image, size=448):
    from PIL import Image, ImageOps
    frame = ImageOps.contain(image, (size, size), Image.Resampling.LANCZOS)
    stream = io.BytesIO()
    frame.save(stream, format="PNG")
    return encode(stream.getvalue(), "png")


class Pipeline:
    def __init__(self, root, threads, base):
        verify_weights(root / "models")
        self.exposure = Exposure(threads)
        self.ocr = Model(root, "Xiaomi-OCR-0-Q8_0.gguf", "mmproj-Xiaomi-OCR-0-F16.gguf", threads, base)
        try:
            self.guard = Model(root, "Sing-Guard-0.8b-Q8_0.gguf", "mmproj-Sing-Guard-0.8b-Q8_0.gguf", threads, base + 1)
        except BaseException:
            self.ocr.close()
            raise

    def close(self):
        self.ocr.close()
        self.guard.close()

    def review(self, request, text_allowed):
        from PIL import Image
        if request.get("kind") not in ("avatar", "layout_icon", "feedback"):
            raise ValueError("Unknown use")
        try:
            image, candidate = prepare(request["image"], request["kind"])
        except (TypeError, ValueError, OSError, SyntaxError, Image.DecompressionBombError):
            return {"outcome": "rejected", "stage": "format"}
        if self.exposure.matches(image):
            return {"outcome": "rejected", "stage": "exposure"}
        picture = visual_input(image)
        document = request["kind"] == "feedback"
        text = self.ocr.infer(visual_input(image, 1280) if document else picture,
                              "Extract the text in the image.", 768 if document else 256)
        if len(text) > 2048 or not text_allowed(text):
            return {"outcome": "rejected", "stage": "text"}
        verdict = self.guard.infer(picture, "", 96, thinking_type="fast")
        if re.match(r"^unsafe\b", verdict, flags=re.I):
            return {"outcome": "rejected", "stage": "guard"}
        if not re.fullmatch(r"safe\s*<answer>\s*safe\s*</answer>", verdict, flags=re.I):
            raise ValueError("Uncertain decision")
        return {"outcome": "approved", "stage": "guard", "image": candidate}


class Handler(socketserver.StreamRequestHandler):
    timeout = 115

    def receive(self, maximum):
        raw = self.rfile.readline(maximum + 1)
        if len(raw) > maximum or not raw.endswith(b"\n"):
            raise ValueError("Invalid request")
        return json.loads(raw)

    def send(self, reply):
        self.wfile.write(json.dumps(reply, separators=(",", ":")).encode() + b"\n")

    def text_allowed(self, text):
        self.send({"stage": "text", "text": text})
        response = self.receive(64)
        if type(response.get("allow")) is not bool:
            raise ValueError("Invalid policy response")
        return response["allow"]

    def keep_alive(self, done):
        for _ in range(8):
            if done.wait(15):
                return
            try:
                self.server.lease.sendall(b"\x01")
            except OSError:
                return

    def handle(self):
        done = threading.Event()
        try:
            request = self.receive(6_668_000)
            if request.get("kind") == "feedback":
                threading.Thread(target=self.keep_alive, args=(done,), daemon=True).start()
            self.send(self.server.pipeline.review(request, self.text_allowed))
        except Exception as error:
            print("review unavailable", type(error).__name__, flush=True)
            try:
                self.send({"outcome": "retry"})
            except OSError:
                pass
        finally:
            done.set()


class ReviewServer(socketserver.UnixStreamServer):
    def verify_request(self, request, client_address):
        return request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12) == self.owner


def serve(args, owner):
    cpus = limit_cpu(args.slot, args.slots, args.threads)
    pipeline = Pipeline(args.root, len(cpus), 17500 + args.slot * 2)
    try:
        path = Path(args.socket)
        if path.is_socket():
            path.unlink()
        with ReviewServer(str(path), Handler) as server:
            server.owner = owner.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
            server.lease = owner
            os.chmod(path, 0o660)
            server.pipeline = pipeline
            server.timeout = 1
            print("ready", cpus, flush=True)
            next_check = 0
            while pipeline.ocr.proc.poll() is None and pipeline.guard.proc.poll() is None:
                if time.monotonic() >= next_check:
                    for model in (pipeline.ocr, pipeline.guard):
                        if model.request("/health", None, 3).get("status") != "ok":
                            raise RuntimeError("Unhealthy inference process")
                    owner.sendall(b"\x01")
                    next_check = time.monotonic() + 10
                server.handle_request()
            raise RuntimeError("Inference process stopped")
    finally:
        pipeline.close()


def supervise(args):
    if os.environ.get("LISTEN_PID") != str(os.getpid()) or os.environ.get("LISTEN_FDS") != "1":
        raise RuntimeError("Missing review control socket")
    with socket.socket(fileno=3) as listener:
        owner, _ = listener.accept()
    with owner:
        owner.settimeout(5)
        if owner.recv(1) != b"\x01" or select.select([owner], [], [], 0)[0]:
            return
        pid = os.fork()
        if not pid:
            serve(args, owner)
            return
        monitor = os.pidfd_open(pid)
        try:
            readable, _, _ = select.select([owner, monitor], [], [])
            if monitor in readable:
                _, status = os.waitpid(pid, 0)
                if os.waitstatus_to_exitcode(status) != 0:
                    raise RuntimeError("Review worker failed")
        finally:
            os.close(monitor)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--slot", type=int, required=True)
    parser.add_argument("--slots", type=int, required=True)
    parser.add_argument("--threads", type=int, required=True)
    parser.add_argument("--socket", required=True)
    supervise(parser.parse_args())


if __name__ == "__main__":
    main()
