import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installed, pack } from "./bundle.mjs";

const keyFile = process.env.OSMIUM_HOT_SIGNING_KEY || join(homedir(), ".ssh", "osmium-main-ed25519.pem");
if (process.argv[2] === "--init") {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
  writeFileSync(keyFile + ".pub", publicKey.export({ type: "spki", format: "pem" }), { flag: "wx" });
  console.log(keyFile + ".pub");
} else {
  const bytes = pack(createPrivateKey(readFileSync(keyFile)));
  const file = resolve(process.argv[2] || join(tmpdir(), "osmium-main-" + Date.now() + ".ohp"));
  writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ file, id: installed().id, size: bytes.length }));
}
