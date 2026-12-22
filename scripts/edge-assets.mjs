// Collects what the edge Worker serves by itself into .open-next/edge: the app's static files plus
// every prerendered page as HTML, as RSC payload and as prefetch segments. Run after the build.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { segmentFile } from "../edge/paths.mjs";

const APP = ".next/server/app";
const OUT = ".open-next/edge";
rmSync(OUT, { recursive: true, force: true });
cpSync(".open-next/assets", OUT, { recursive: true });

const put = (file, body) => {
  mkdirSync(dirname(join(OUT, file)), { recursive: true });
  writeFileSync(join(OUT, file), body);
};
const pages = [];
for (const f of readdirSync(APP, { recursive: true }).map((x) => String(x).replaceAll("\\", "/"))) {
  if (!f.endsWith(".meta") || f.split("/").some((s) => s.startsWith("_"))) continue;
  const name = f.slice(0, -".meta".length);
  const src = join(APP, name);
  if (!existsSync(`${src}.html`) || !existsSync(`${src}.rsc`)) continue;
  const meta = JSON.parse(readFileSync(`${src}.meta`, "utf8"));
  if (meta.status && meta.status !== 200) continue;
  put(`__p/${name}/html`, readFileSync(`${src}.html`));
  put(`__p/${name}/rsc`, readFileSync(`${src}.rsc`));
  for (const seg of meta.segmentPaths ?? []) put(`__p/${name}/${segmentFile(seg)}`, readFileSync(`${src}.segments${seg}.segment.rsc`));
  pages.push(name === "index" ? "/" : `/${name}`);
}
for (const must of ["/", "/market", "/docs", "/base", "/quantum", "/login", "/signup"]) if (!pages.includes(must)) throw new Error(`${must} was not prerendered`);
writeFileSync(".open-next/edge-pages.json", JSON.stringify(pages.sort()));
console.log(`edge: ${pages.length} prerendered pages`);
