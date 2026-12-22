/** Client-safe lists shared by the catalog, market UI and seller form. */
import { FINANCE } from "./features";

const ALL_CATEGORIES = ["base", "quantum", "research", "search", "dev", "web", "security", "geo", "finance", "science", "gov", "media", "utility", "ai", "other"] as const;
export const CATEGORIES_CLIENT = ALL_CATEGORIES.filter((c) => FINANCE || c !== "finance");

/** What kind of work a service is. Services are listed apart from tools: people deliver them, see services.ts. */
export const SERVICE_CATEGORIES = ["development", "automation", "data", "security", "quantum", "design", "writing", "research", "other"] as const;

/** Resource kinds shown as market tabs. Models are listed separately. */
export const KINDS = ["api", "data", "skill", "run"] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_LABEL: Record<Kind | "model" | "service", string> = {
  api: "APIs",
  data: "Data",
  skill: "Skills",
  run: "Runs",
  model: "Models",
  service: "Services",
};
