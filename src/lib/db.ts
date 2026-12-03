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
CREATE TABLE IF NOT EXISTS ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  delta_micros INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  created_at INTEGER NOT NULL
);
`;

type DbState = { client: Client; ready: Promise<void> };
const g = globalThis as unknown as { __tollvexDb?: DbState };

function init(): DbState {
  const url = process.env.DATABASE_URL ?? "file:./data/tollvex.db";
  if (url.startsWith("file:")) mkdirSync("./data", { recursive: true });
  const client = createClient({ url, authToken: process.env.DATABASE_AUTH_TOKEN });
  const ready = client.executeMultiple(SCHEMA);
  return { client, ready };
}

export async function db(): Promise<Client> {
  g.__tollvexDb ??= init();
  await g.__tollvexDb.ready;
  return g.__tollvexDb.client;
}

export const now = () => Date.now();
export const newId = () => crypto.randomUUID();
