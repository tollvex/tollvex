// Runs the Next.js CLI with local secrets from .secrets.local loaded into the environment.
// Secrets live outside .env* files because the Cloudflare adapter bundles every .env* file into the Worker.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

try {
  process.loadEnvFile(".secrets.local");
} catch {
  // no local secrets: fine for development
}

const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
const child = spawn(process.execPath, [nextBin, ...process.argv.slice(2)], { stdio: "inherit" });
child.on("exit", (code, signal) => (signal ? process.kill(process.pid, signal) : process.exit(code ?? 0)));
