import "server-only";
import { DEV_TOOLS } from "./dev";
import { FINANCE_TOOLS } from "./finance";
import { GEO_TOOLS } from "./geo";
import { RUN_TOOLS } from "./runs";
import { SCIENCE_TOOLS } from "./science";
import { SEARCH_TOOLS } from "./search";
import type { BuiltinTool } from "./shared";
import { SKILL_TOOLS } from "./skills";
import { UTILITY_TOOLS } from "./utility";
import { ATTRIBUTIONS } from "./attributions";
import { CULTURE_TOOLS } from "./culture";
import { GOV_TOOLS } from "./gov";
import { LOCAL_TOOLS } from "./local";
import { MORE_TOOLS } from "./more";

export type { BuiltinTool } from "./shared";

const ALL: BuiltinTool[] = [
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
  ...SKILL_TOOLS,
  ...RUN_TOOLS,
];

export const BUILTIN_TOOLS: BuiltinTool[] = ALL.map((t) => ({ ...t, attribution: t.attribution ?? ATTRIBUTIONS[t.slug] }));

const dupes = BUILTIN_TOOLS.map((t) => t.slug).filter((s, i, a) => a.indexOf(s) !== i);
if (dupes.length) throw new Error(`duplicate tool slugs: ${dupes.join(", ")}`);
