import base64
import collections
import http.client
import json
import os
import queue
import re
import ssl
import subprocess
import threading
import time
from pathlib import Path

from cryptography.hazmat.primitives.serialization import load_pem_private_key


HOST = "api.osmium.org.cn"
ENDPOINT = "/api/email/delivery-report"
LIFETIME = 660
CAPACITY = 20000
MESSAGE_ID = re.compile(r"^([A-Za-z0-9]{5,22}): message-id=<osmium-d1\.([a-f0-9]{48})@mail\.osmiumremote\.org>$")
QUEUE_ID = re.compile(r"^([A-Za-z0-9]{5,22}): ")
OUTCOME = re.compile(r", dsn=(\d)\.\d+\.\d+, status=([a-z]+) \(")


def publish(key, context, receipt, state):
    payload = f"osmium-mail-v1:{int(time.time())}:{receipt}:{state}".encode("ascii")
    signature = base64.urlsafe_b64encode(key.sign(payload)).rstrip(b"=").decode("ascii")
    connection = http.client.HTTPSConnection(HOST, timeout=6, context=context)
    try:
        connection.request("POST", ENDPOINT, payload, {
            "Content-Type": "application/octet-stream",
            "X-Osmium-Mail-Signature": signature,
            "Cache-Control": "no-store",
        })
        return connection.getresponse().status == 204
    finally:
        connection.close()


def submit(events, key, context):
    while True:
        receipt, state, expires = events.get()
        delay = 1
        while time.time() < expires:
            try:
                if publish(key, context, receipt, state):
                    print("Delivery receipt acknowledged", state, flush=True)
                    break
            except (OSError, http.client.HTTPException):
                pass
            if delay == 1:
                print("Delivery receipt pending retry", flush=True)
            time.sleep(min(delay, max(0, expires - time.time())))
            delay = min(delay * 2, 30)
        events.task_done()


def follow(events):
    pending = collections.OrderedDict()
    args = [
        "/usr/bin/journalctl", "--follow", "--no-tail", "--no-pager", "--output=json",
        "--since", f"@{int(time.time()) - LIFETIME}",
        "--output-fields=MESSAGE,_EXE,SYSLOG_IDENTIFIER", "_SYSTEMD_UNIT=postfix@-.service",
        "SYSLOG_IDENTIFIER=postfix/cleanup", "SYSLOG_IDENTIFIER=postfix/smtp",
    ]
    with subprocess.Popen(args, stdout=subprocess.PIPE) as journal:
        for raw in journal.stdout:
            try:
                event = json.loads(raw)
                at = int(event["__REALTIME_TIMESTAMP"]) / 1000000
                line = event["MESSAGE"]
                if not isinstance(line, str) or not 0 < len(line) <= 32768:
                    continue
            except (ValueError, KeyError, TypeError):
                continue
            now = time.time()
            while pending and next(iter(pending.values()))[1] <= now:
                pending.popitem(last=False)
            match = QUEUE_ID.match(line)
            if not match:
                continue
            queue_id = match[1]
            if event.get("_EXE") == "/usr/lib/postfix/sbin/cleanup":
                pending.pop(queue_id, None)
                message = MESSAGE_ID.fullmatch(line)
                if message and now - LIFETIME < at <= now + 30:
                    if len(pending) >= CAPACITY:
                        pending.popitem(last=False)
                    pending[queue_id] = (message[2], at + LIFETIME)
            elif event.get("_EXE") == "/usr/lib/postfix/sbin/smtp" and queue_id in pending:
                result = OUTCOME.search(line)
                if not result or (result[1], result[2]) not in {("2", "sent"), ("5", "bounced")}:
                    continue
                receipt, expires = pending.pop(queue_id)
                state = "sent" if result[2] == "sent" else "rejected"
                events.put((receipt, state, expires))


def main():
    key_path = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "receipt.pem"
    key = load_pem_private_key(key_path.read_bytes(), password=None)
    context = ssl.create_default_context()
    events = queue.Queue(maxsize=CAPACITY)
    for _ in range(4):
        threading.Thread(target=submit, args=(events, key, context), daemon=True).start()
    follow(events)


if __name__ == "__main__":
    main()
