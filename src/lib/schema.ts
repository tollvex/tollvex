/** A deliberately small subset of JSON Schema: one flat object of typed fields. */
export type FieldType = "string" | "number" | "integer" | "boolean" | "array" | "object";

export type FieldSchema = {
  type: FieldType;
  description?: string;
  enum?: (string | number)[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
};

export type InputSchema = {
  type: "object";
  properties: Record<string, FieldSchema>;
  required?: string[];
};

function typeOf(v: unknown): FieldType | "null" {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v as FieldType;
}

/** Returns the input with defaults applied, or throws a readable message. */
export function validateInput(schema: InputSchema, input: unknown): Record<string, unknown> {
  if (input === undefined || input === null) input = {};
  if (typeOf(input) !== "object") throw new Error("input must be a JSON object");
  const obj = { ...(input as Record<string, unknown>) };

  for (const name of schema.required ?? []) {
    if (obj[name] === undefined || obj[name] === "") throw new Error(`missing required field "${name}"`);
  }
  for (const [name, field] of Object.entries(schema.properties)) {
    const v = obj[name];
    if (v === undefined) {
      if (field.default !== undefined) obj[name] = field.default;
      continue;
    }
    const t = typeOf(v);
    const ok = t === field.type || (field.type === "number" && t === "integer");
    if (!ok) throw new Error(`field "${name}" must be ${field.type}, got ${t}`);
    if (field.enum && !field.enum.includes(v as string | number)) {
      throw new Error(`field "${name}" must be one of: ${field.enum.join(", ")}`);
    }
    if (typeof v === "number") {
      if (field.minimum !== undefined && v < field.minimum) throw new Error(`field "${name}" must be >= ${field.minimum}`);
      if (field.maximum !== undefined && v > field.maximum) throw new Error(`field "${name}" must be <= ${field.maximum}`);
    }
  }
  return obj;
}

export function isInputSchema(v: unknown): v is InputSchema {
  if (typeOf(v) !== "object") return false;
  const s = v as Record<string, unknown>;
  if (s.type !== "object" || typeOf(s.properties) !== "object") return false;
  const types = ["string", "number", "integer", "boolean", "array", "object"];
  for (const f of Object.values(s.properties as Record<string, unknown>)) {
    if (typeOf(f) !== "object" || !types.includes((f as FieldSchema).type)) return false;
  }
  if (s.required !== undefined && !(Array.isArray(s.required) && s.required.every((x) => typeof x === "string"))) {
    return false;
  }
  return true;
}
