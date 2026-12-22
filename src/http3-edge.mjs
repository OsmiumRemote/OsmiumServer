import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { resolve } from "node:path";

export function http3Edge({ bin, host, port, role, cert, key }) {
  const channel = randomBytes(32).toString("hex");
  let worker, timer, stopped = false, ready = false;
  const authority = ip => (ip.includes(":") ? "[" + ip + "]" : ip) + ":" + port;
  const loopback = host === "::" ? "::1" : host === "0.0.0.0" ? "127.0.0.1" : host;
  function start() {
    if (!bin || !cert || !key || stopped || worker) return;
    const child = worker = spawn(bin, [], {
      windowsHide: true,
      env: {
        SystemRoot: process.env.SystemRoot, H3_LISTEN: authority(host), H3_ORIGIN: authority(loopback),
        H3_ROLE: role, H3_CHANNEL: channel, H3_CERT: resolve(cert), H3_KEY: resolve(key)
      },
      stdio: ["pipe", "pipe", "inherit"]
    });
    child.stdout.once("data", data => {
      if (child !== worker || data.toString().trim() !== "ready") return;
      ready = true;
      console.log("[HTTP/3] " + role + " UDP ready on " + port);
    });
    child.stdin.on("error", () => {});
    child.on("error", () => {});
    child.once("close", () => {
      ready = false;
      worker = null;
      if (!stopped) {
        console.warn("[HTTP/3] " + role + " unavailable, keeping TCP HTTPS");
        timer = setTimeout(start, 30000).unref();
      }
    });
  }
  return {
    start,
    get ready() { return ready; },
    address(req) {
      const ip = req.headers["x-osmium-edge-address"];
      if (!ready || req.headers["x-osmium-edge"] !== channel || typeof ip !== "string" || !isIP(ip)) return null;
      delete req.headers["x-osmium-edge"];
      delete req.headers["x-osmium-edge-address"];
      return ip;
    },
    close() {
      stopped = true;
      clearTimeout(timer);
      worker?.stdin.end();
    }
  };
}
