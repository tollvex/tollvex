import "server-only";
import { createClient, type Client } from "@libsql/client";
import { mkdirSync } from "node:fs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  balance_micros INTEGER NOT NULL DEFAULT 0,
  earnings_micros INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  seller_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  summary TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_micros INTEGER NOT NULL,
  endpoint_url TEXT NOT NULL,
  secret TEXT NOT NULL,
  input_schema TEXT NOT NULL,
  example_input TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  api_key_id TEXT,
  resource TEXT NOT NULL,
  kind TEXT NOT NULL,
  units TEXT NOT NULL,
  cost_micros INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  latency_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_user_created ON usage(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS usage_created ON usage(created_at);
CREATE INDEX IF NOT EXISTS usage_key_created ON usage(api_key_id, created_at);
CREATE TABLE IF NOT EXISTS ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  delta_micros INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS email_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS email_codes_user ON email_codes(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  user_id TEXT,
  resource TEXT NOT NULL,
  network TEXT NOT NULL,
  payer TEXT NOT NULL,
  amount_micros INTEGER NOT NULL,
  tx TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (network, tx)
);
CREATE TABLE IF NOT EXISTS health_checks (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  ok INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  error TEXT,
  checked_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS health_slug_checked ON health_checks(slug, checked_at DESC);
CREATE INDEX IF NOT EXISTS health_checked ON health_checks(checked_at);
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (slug, user_id)
);
CREATE INDEX IF NOT EXISTS reviews_slug_updated ON reviews(slug, updated_at DESC);
CREATE INDEX IF NOT EXISTS usage_resource_created ON usage(resource, created_at);
CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  provider_id TEXT NOT NULL REFERENCES users(id),
  provider_name TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  summary TEXT NOT NULL,
  description TEXT NOT NULL,
  price TEXT NOT NULL,
  turnaround TEXT NOT NULL,
  url TEXT,
  status TEXT NOT NULL DEFAULT 'live',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS services_provider ON services(provider_id);
CREATE TABLE IF NOT EXISTS service_requests (
  id TEXT PRIMARY KEY,
  service_id TEXT NOT NULL REFERENCES services(id),
  buyer_id TEXT NOT NULL REFERENCES users(id),
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  emailed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS service_requests_service ON service_requests(service_id, created_at DESC);
CREATE INDEX IF NOT EXISTS service_requests_buyer ON service_requests(buyer_id, created_at DESC);
`;

/** Column additions for tables that already exist. Each runs once; the check makes them idempotent. */
const MIGRATIONS: { table: string; column: string; ddl: string }[] = [
  { table: "users", column: "email_verified_at", ddl: "ALTER TABLE users ADD COLUMN email_verified_at INTEGER" },
  // Per-key policy (src/lib/keys.ts): JSON array of tool patterns or NULL for all, own daily limit, models on/off.
  { table: "api_keys", column: "scopes", ddl: "ALTER TABLE api_keys ADD COLUMN scopes TEXT" },
  { table: "api_keys", column: "daily_limit", ddl: "ALTER TABLE api_keys ADD COLUMN daily_limit INTEGER" },
  { table: "users", column: "github_id", ddl: "ALTER TABLE users ADD COLUMN github_id TEXT" },
  { table: "api_keys", column: "allow_models", ddl: "ALTER TABLE api_keys ADD COLUMN allow_models INTEGER NOT NULL DEFAULT 1" },
];

/**
 * Bump when SCHEMA or MIGRATIONS change. A stored matching version skips the whole migration in one
 * round trip (Turso refuses PRAGMA user_version writes, so it lives in a meta table).
 */
const SCHEMA_VERSION = "2";

async function migrate(client: Client) {
  const v = await client.execute("SELECT value FROM meta WHERE key = 'schema_version'").catch(() => null);
  if (v?.rows[0]?.[0] === SCHEMA_VERSION) return;
  await client.executeMultiple(SCHEMA);
  for (const m of MIGRATIONS) {
    const cols = await client.execute(`PRAGMA table_info(${m.table})`);
    if (!cols.rows.some((r) => r.name === m.column)) await client.execute(m.ddl);
  }
  await client.execute("CREATE UNIQUE INDEX IF NOT EXISTS users_github ON users(github_id)");
  await client.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  await client.execute({ sql: "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", args: [SCHEMA_VERSION] });
}

type DbState = { client: Client; ready: Promise<void> };
const g = globalThis as unknown as { __tollvexDb?: DbState };

function init(): DbState {
  const url = process.env.DATABASE_URL ?? "file:./data/tollvex.db";
  if (url.startsWith("file:")) mkdirSync("./data", { recursive: true });
  const client = createClient({ url, authToken: process.env.DATABASE_AUTH_TOKEN });
  const ready = migrate(client);
  return { client, ready };
}

export async function db(): Promise<Client> {
  g.__tollvexDb ??= init();
  await g.__tollvexDb.ready;
  return g.__tollvexDb.client;
}

export const now = () => Date.now();
export const newId = () => crypto.randomUUID();
