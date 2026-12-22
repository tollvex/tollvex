import "server-only";
import { DEV_TOOLS } from "./dev";
import { FINANCE_TOOLS } from "./finance";
import { GEO_TOOLS } from "./geo";
import { RUN_TOOLS } from "./runs";
import { SCIENCE_TOOLS } from "./science";
import { SEARCH_TOOLS } from "./search";
import type { BuiltinTool } from "./shared";
import { declareCacheTtl } from "../cache";
import { FINANCE } from "../features";
import { SKILL_TOOLS } from "./skills";
import { UTILITY_TOOLS } from "./utility";
import { ATTRIBUTIONS } from "./attributions";
import { CULTURE_TOOLS } from "./culture";
import { GOV_TOOLS } from "./gov";
import { LOCAL_TOOLS } from "./local";
import { MORE_TOOLS } from "./more";
import { QUANTUM_TOOLS } from "./quantum";
import { FINANCE_KEYED_TOOLS } from "./finance-keyed";
import { BASE_ONCHAIN_TOOLS } from "./base-onchain";
import { BASE_NATIVE_TOOLS } from "./base-native";
import { GEO_KEYED_TOOLS } from "./geo-keyed";
import { MISC_KEYED_TOOLS } from "./misc-keyed";
import { RESEARCH_KEYED_TOOLS } from "./research-keyed";
import { WEB_KEYED_TOOLS } from "./web-keyed";

export type { BuiltinTool } from "./shared";

const ALL: BuiltinTool[] = [
  ...BASE_NATIVE_TOOLS,
  ...QUANTUM_TOOLS,
  ...WEB_KEYED_TOOLS,
  ...SEARCH_TOOLS,
  ...DEV_TOOLS,
  ...GEO_TOOLS,
  ...FINANCE_TOOLS,
  ...SCIENCE_TOOLS,
  ...UTILITY_TOOLS,
  ...LOCAL_TOOLS,
  ...GOV_TOOLS,
  ...CULTURE_TOOLS,
  ...MORE_TOOLS,
  ...FINANCE_KEYED_TOOLS,
  ...BASE_ONCHAIN_TOOLS,
  ...GEO_KEYED_TOOLS,
  ...RESEARCH_KEYED_TOOLS,
  ...MISC_KEYED_TOOLS,
  ...SKILL_TOOLS,
  ...RUN_TOOLS,
];

/**
 * Built and working, but not offered: these answer 429 to every request from Cloudflare's shared
 * addresses, whatever quota the key has left (no health check ever passed, same keys work elsewhere). A tool that
 * cannot run in production does not belong in the catalog. Remove a prefix to bring it back.
 * blockscout.*: Blockscout PRO serves Base only on paid plans (verified 2026-12-23). dexscreener.*: Cloudflare error 1015
 * from Worker addresses (coingecko.dex covers the same pools).
 */
const BLOCKED_IN_PRODUCTION = /^(discogs|zerion|alphavantage|blockscout)\.|^dexscreener\./;

export const BUILTIN_TOOLS: BuiltinTool[] = ALL.filter((t) => !BLOCKED_IN_PRODUCTION.test(t.slug) && (FINANCE || t.category !== "finance")).map((t) => ({ ...t, attribution: t.attribution ?? ATTRIBUTIONS[t.slug] }));

for (const t of BUILTIN_TOOLS) if (t.cacheTtl) declareCacheTtl(t.slug, t.cacheTtl);

/** Every slug Tollvex has built, also the ones not offered now, so no community listing can take their names. */
export const RESERVED_SLUGS = new Set(ALL.map((t) => t.slug));

const dupes = ALL.map((t) => t.slug).filter((s, i, a) => a.indexOf(s) !== i);
if (dupes.length) throw new Error(`duplicate tool slugs: ${dupes.join(", ")}`);
