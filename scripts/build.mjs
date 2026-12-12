// Builds the Worker. Public pages are prerendered, and which tools and models they list depends on
// which upstream keys production has. So the build runs with the names of the Worker's secrets set to
// a placeholder: the pages match production and no secret value ever reaches the build output.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const sh = (cmd, opts) => spawnSync(cmd, { shell: true, encoding: "utf8", ...opts });
const listed = sh("npx wrangler secret list --format json");
let names;
try {
  names = JSON.parse(listed.stdout.slice(listed.stdout.indexOf("["))).map((s) => s.name);
} catch {
  console.error("Could not list the Worker's secrets; is wrangler logged in?\n" + listed.stderr);
  process.exit(1);
}
const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, ""));
const env = { ...process.env, ...config.vars };
// The database is never read while prerendering; leaving it unset makes sure of that.
for (const n of names) if (!n.startsWith("DATABASE_")) env[n] = "set-in-production";

const run = sh("npx opennextjs-cloudflare build", { env, stdio: "inherit" });
if (run.status) process.exit(run.status);
await import("./edge-assets.mjs");
