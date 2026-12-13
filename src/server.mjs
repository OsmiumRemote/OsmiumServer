import { Worker } from "node:worker_threads";
import vm from "node:vm";

if (vm.SourceTextModule) {
  await import("./host.mjs");
} else {
  const host = new Worker(new URL("./host.mjs", import.meta.url), { execArgv: ["--experimental-vm-modules"] });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => host.postMessage(signal));
  host.once("exit", code => { process.exitCode = code; });
}
