/**
 * What the store-values scripts have applied so far, per item, in the `store_values_applied` table
 * (migrations 0010 and 0011): the hash of the content the item was last applied from, and that content.
 *
 * The apply scripts compare the content files against this record, never against the live database
 * alone, so an owner's edit in admin survives every run in which the file did not change: they write
 * only what the file changed since the last apply. Keys: `setting:<key>`, `vibe-copy:<slug>`,
 * `type-copy:<slug>`, `catalogue-product:<slug>` (the deploy script's per-piece rows have other keys).
 */
import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import type { DbClient } from "@/server/services/queries/shared";

/** JSON with object keys sorted, so equal values always give the same text (and hash). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export const sha256 = (input: string | Uint8Array): string =>
  createHash("sha256").update(input).digest("hex");

export const hashJson = (value: unknown): string => sha256(canonicalJson(value));

export interface AppliedRecord {
  hash: string;
  /** The content that was applied; null for a record written before migration 0011. */
  data: unknown;
}

/** Every record whose key starts with `prefix`, by key. */
export async function readApplied(
  db: DbClient,
  prefix: string,
): Promise<Map<string, AppliedRecord>> {
  const rows = (await db.execute(
    sql`SELECT "key", "hash", "data" FROM "store_values_applied" WHERE starts_with("key", ${prefix})`,
  )) as unknown as { key: string; hash: string; data: unknown }[];
  return new Map(rows.map((r) => [r.key, { hash: r.hash, data: r.data }]));
}

export async function recordApplied(
  db: DbClient,
  key: string,
  hash: string,
  data: unknown,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO "store_values_applied" ("key", "hash", "data")
    VALUES (${key}, ${hash}, ${JSON.stringify(data)}::jsonb)
    ON CONFLICT ("key") DO UPDATE
      SET "hash" = EXCLUDED."hash", "data" = EXCLUDED."data", "applied_at" = now()
  `);
}
