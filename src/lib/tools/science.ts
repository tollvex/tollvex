import "server-only";
import { getJson, PRICE, q, UpstreamError, type BuiltinTool } from "./shared";

const first = (v: unknown) => (Array.isArray(v) ? String(v[0] ?? "") : null);
const clip = (s: string | null, n = 600) => (s && s.length > n ? `${s.slice(0, n)}…` : s);

export const SCIENCE_TOOLS: BuiltinTool[] = [
  {
    slug: "fda.drug_label",
    name: "FDA drug label",
    kind: "data",
    category: "science",
    summary: "Indications, warnings, dosage and active ingredients from official US drug labels.",
    description: "openFDA drug label endpoint. Search by brand or generic name. Informational only, not medical advice.",
    priceMicros: PRICE.basic,
    upstream: "openFDA",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "Brand or generic name" } }, required: ["name"] },
    example: { name: "ibuprofen" },
    async run({ name }) {
      const n = String(name).replace(/"/g, "");
      const r = await getJson<{ results: Record<string, unknown>[] }>(
        `https://api.fda.gov/drug/label.json?limit=1&search=${q(`openfda.brand_name:"${n}" openfda.generic_name:"${n}"`)}`,
      );
      const d = r.results[0];
      const o = (d.openfda ?? {}) as Record<string, string[]>;
      return {
        brand_names: o.brand_name ?? [],
        generic_names: o.generic_name ?? [],
        manufacturer: o.manufacturer_name?.[0] ?? null,
        route: o.route ?? [],
        active_ingredient: clip(first(d.active_ingredient)),
        purpose: clip(first(d.purpose)),
        indications: clip(first(d.indications_and_usage)),
        warnings: clip(first(d.warnings) ?? first(d.boxed_warning)),
        dosage: clip(first(d.dosage_and_administration)),
        effective_time: d.effective_time ?? null,
      };
    },
  },
  {
    slug: "clinicaltrials.search",
    name: "Clinical trials search",
    kind: "data",
    category: "science",
    summary: "Registered clinical studies by condition or keyword, with status and phase.",
    description: "ClinicalTrials.gov API v2.",
    priceMicros: PRICE.basic,
    upstream: "ClinicalTrials.gov",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        status: { type: "string", enum: ["any", "RECRUITING", "COMPLETED", "ACTIVE_NOT_RECRUITING"], default: "any" },
        limit: { type: "integer", default: 5, minimum: 1, maximum: 20 },
      },
      required: ["query"],
    },
    example: { query: "long covid", status: "RECRUITING", limit: 3 },
    async run({ query, status, limit }) {
      const st = status === "any" ? "" : `&filter.overallStatus=${status}`;
      const r = await getJson<{ studies: { protocolSection: { identificationModule: { nctId: string; briefTitle: string }; statusModule: { overallStatus: string; startDateStruct?: { date: string } }; designModule?: { phases?: string[]; enrollmentInfo?: { count: number } }; conditionsModule?: { conditions?: string[] }; sponsorCollaboratorsModule?: { leadSponsor?: { name: string } } } }[] }>(
        `https://clinicaltrials.gov/api/v2/studies?query.term=${q(String(query))}&pageSize=${limit}${st}`,
      );
      return r.studies.map(({ protocolSection: p }) => ({
        nct_id: p.identificationModule.nctId,
        title: p.identificationModule.briefTitle,
        status: p.statusModule.overallStatus,
        phases: p.designModule?.phases ?? [],
        conditions: p.conditionsModule?.conditions ?? [],
        enrollment: p.designModule?.enrollmentInfo?.count ?? null,
        sponsor: p.sponsorCollaboratorsModule?.leadSponsor?.name ?? null,
        start: p.statusModule.startDateStruct?.date ?? null,
        url: `https://clinicaltrials.gov/study/${p.identificationModule.nctId}`,
      }));
    },
  },
  {
    slug: "food.product",
    name: "Food product by barcode",
    kind: "data",
    category: "science",
    summary: "Nutrition facts, Nutri-Score, NOVA group, ingredients and allergens by barcode.",
    description: "Open Food Facts product database.",
    priceMicros: PRICE.basic,
    upstream: "Open Food Facts",
    inputSchema: { type: "object", properties: { barcode: { type: "string", description: "EAN/UPC barcode" } }, required: ["barcode"] },
    example: { barcode: "3017624010701" },
    async run({ barcode }) {
      const r = await getJson<{ status: number; product?: Record<string, unknown> & { nutriments?: Record<string, number> } }>(
        `https://world.openfoodfacts.org/api/v2/product/${q(String(barcode))}.json?fields=product_name,brands,quantity,nutriscore_grade,nova_group,ingredients_text,allergens_tags,nutriments,categories`,
      );
      if (r.status !== 1 || !r.product) throw new UpstreamError("product not found");
      const p = r.product;
      const n = p.nutriments ?? {};
      return {
        name: p.product_name ?? null,
        brands: p.brands ?? null,
        quantity: p.quantity ?? null,
        nutriscore: p.nutriscore_grade ?? null,
        nova_group: p.nova_group ?? null,
        allergens: ((p.allergens_tags as string[]) ?? []).map((a) => a.replace(/^en:/, "")),
        per_100g: {
          energy_kcal: n["energy-kcal_100g"] ?? null,
          fat_g: n.fat_100g ?? null,
          saturated_fat_g: n["saturated-fat_100g"] ?? null,
          carbs_g: n.carbohydrates_100g ?? null,
          sugars_g: n.sugars_100g ?? null,
          protein_g: n.proteins_100g ?? null,
          salt_g: n.salt_100g ?? null,
        },
        ingredients: clip((p.ingredients_text as string) ?? null, 800),
      };
    },
  },
  {
    slug: "dictionary.define",
    name: "English dictionary",
    kind: "api",
    category: "utility",
    summary: "Definitions, phonetics and examples for an English word.",
    description: "Backed by the Free Dictionary API (Wiktionary data).",
    priceMicros: 300,
    upstream: "Free Dictionary API",
    inputSchema: { type: "object", properties: { word: { type: "string", description: "A single English word" } }, required: ["word"] },
    example: { word: "toll" },
    async run({ word }) {
      const r = await getJson<{ word: string; phonetic?: string; meanings: { partOfSpeech: string; definitions: { definition: string; example?: string }[]; synonyms?: string[] }[] }[]>(
        `https://api.dictionaryapi.dev/api/v2/entries/en/${q(String(word))}`,
      );
      return r.map((e) => ({
        word: e.word,
        phonetic: e.phonetic ?? null,
        meanings: e.meanings.map((m) => ({
          part_of_speech: m.partOfSpeech,
          definitions: m.definitions.slice(0, 3).map((d) => ({ definition: d.definition, example: d.example ?? null })),
          synonyms: (m.synonyms ?? []).slice(0, 8),
        })),
      }));
    },
  },
];
