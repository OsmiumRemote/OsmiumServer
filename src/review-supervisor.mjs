import { createConnection } from "node:net";

const startupTimeout = 180_000;
const idleTimeout = 35_000;
const workTimeout = 135_000;

export function reviewSupervisor(controlPath, slot) {
  let lease, retry, ready = false, closing = false;
  let failures = 0, errors = 0, readyAt = 0;

  function connect() {
    if (closing || lease) return;
    const socket = lease = createConnection({ path: controlPath });
    socket.setTimeout(startupTimeout);
    socket.once("connect", () => socket.write(Buffer.from([1])));
    socket.on("data", bytes => {
      if (closing || socket.destroyed) return;
      if (!bytes.every(byte => byte === 1)) return socket.destroy();
      if (!ready) {
        ready = true;
        errors = 0;
        readyAt = performance.now();
        socket.setTimeout(idleTimeout);
        console.info("[ImageReview] Worker ready", slot);
      } else if (performance.now() - readyAt > 60_000) failures = 0;
    });
    socket.once("timeout", () => socket.destroy());
    socket.once("error", () => socket.destroy());
    socket.once("close", () => {
      lease = undefined;
      ready = false;
      if (closing) return;
      const delay = Math.min(60_000, 3000 * 2 ** Math.min(failures++, 5));
      console.warn("[ImageReview] Worker disconnected, reloading", slot, delay);
      retry = setTimeout(connect, delay).unref();
    });
  }

  return {
    start: connect,
    get ready() { return ready && !lease.destroyed; },
    begin() {
      const socket = lease;
      socket.setTimeout(workTimeout);
      return success => {
        if (socket !== lease || socket.destroyed) return;
        socket.setTimeout(idleTimeout);
        if (success) errors = 0;
        else if (++errors >= 2) socket.destroy();
      };
    },
    close() {
      closing = true;
      clearTimeout(retry);
      lease?.destroy();
    }
  };
}
