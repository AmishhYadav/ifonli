/**
 * The owner-safe core of apply-settings-content.ts: settings.json values and collections.json copy.
 *
 * Both are applied against a record of what was applied last time (`applied.ts`), not just against
 * the live database, so the owner's edits in admin survive an unrelated change to the files:
 *
 *   - a value or copy that is still a placeholder (or missing) is always filled from the file;
 *   - one that is real in the database is written only when ITS value in the file differs from the
 *     value recorded at the last apply (the file changed it, so the file wins for that key);
 *   - nothing recorded yet (the first run after this was introduced, or a database set up by hand):
 *     the database is taken as applied. The file value is recorded and the database is left alone.
 *
 * Every write goes through the admin services (validation, audit, `is_placeholder` cleared).
 */
import { isDeepStrictEqual } from "node:util";

import { updateTypeCopy, updateVibeCopy } from "@/server/services/admin/collections";
import { SettingAdminValidationError, updateSettingAdmin } from "@/server/services/admin/settings";
import type { AdminActor } from "@/server/services/admin/products";
import type { DbClient } from "@/server/services/queries/shared";
import { SETTINGS, isSettingKey } from "@/server/services/settings-registry";
import { productTypes, settings, vibes } from "@/server/db/schema";

import { hashJson, readApplied, recordApplied } from "./applied";

export type Log = (section: string, message: string) => void;

export interface ApplyCounts {
  failures: number;
  /** Written from the file. */
  written: number;
  /** Already equal to the file. */
  unchanged: number;
  /** The database has a real value that the file did not change: left alone. */
  kept: number;
}

const errorText = (error: unknown): string =>
  error instanceof SettingAdminValidationError
    ? error.issues.map((i) => `${i.path || "(value)"}: ${i.message}`).join("; ")
    : error instanceof Error
      ? error.message
      : String(error);

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------
export async function applySettingValues(
  db: DbClient,
  values: Record<string, unknown>,
  actor: AdminActor,
  log: Log = () => {},
): Promise<ApplyCounts> {
  const rows = await db.select().from(settings);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const applied = await readApplied(db, "setting:");
  const counts: ApplyCounts = { failures: 0, written: 0, unchanged: 0, kept: 0 };

  for (const [key, raw] of Object.entries(values)) {
    if (key === "_note") continue;
    if (!isSettingKey(key)) {
      log("settings", `UNKNOWN key in settings.json: ${key}`);
      counts.failures++;
      continue;
    }
    const def = SETTINGS[key];
    if ("locked" in def && def.locked) {
      log("settings", `skip locked: ${key}`);
      continue;
    }
    const fileHash = hashJson(raw);
    const recorded = applied.get(`setting:${key}`);
    const existing = byKey.get(key);
    const isReal = !!existing && !existing.isPlaceholder;
    const parsed = def.schema.safeParse(raw);

    if (isReal && parsed.success && isDeepStrictEqual(existing.value, parsed.data)) {
      counts.unchanged++;
      if (recorded?.hash !== fileHash) await recordApplied(db, `setting:${key}`, fileHash, { value: raw });
      continue;
    }
    if (isReal && recorded?.hash === fileHash) {
      counts.kept++; // the file did not change this key since it was applied: the owner's value stands
      continue;
    }
    if (isReal && !recorded) {
      counts.kept++; // nothing recorded: the database is the applied state
      log("settings", `${key}: no record of an earlier apply, kept the database value`);
      await recordApplied(db, `setting:${key}`, fileHash, { value: raw });
      continue;
    }
    try {
      await updateSettingAdmin(db, key, raw, actor);
      await recordApplied(db, `setting:${key}`, fileHash, { value: raw });
      counts.written++;
      if (isReal) log("settings", `${key}: changed in settings.json, written`);
    } catch (error) {
      counts.failures++;
      log("settings", `FAILED ${key}: ${errorText(error)}`);
    }
  }
  log(
    "settings",
    `${counts.written} written, ${counts.unchanged} already up to date, ${counts.kept} kept as edited in admin`,
  );
  return counts;
}

// ---------------------------------------------------------------------------------------------
// Vibe and product-type copy
// ---------------------------------------------------------------------------------------------
export interface VibeCopy {
  name: string;
  description: string;
  heroCopy: string;
  seoTitle: string;
  seoDesc: string;
}
export interface TypeCopy {
  name: string;
  definition: string;
  seoTitle: string;
  seoDesc: string;
}
export interface CollectionsFile {
  vibes: Record<string, VibeCopy>;
  types: Record<string, TypeCopy>;
}

/** Copy the seed left behind (nothing in the table says so, unlike settings). */
const looksPlaceholder = (...parts: (string | null)[]): boolean =>
  !parts[0] || parts.some((p) => p !== null && /PLACEHOLDER/i.test(p));

export async function applyCollectionCopy(
  db: DbClient,
  copy: CollectionsFile,
  actor: AdminActor,
  log: Log = () => {},
): Promise<ApplyCounts> {
  const applied = await readApplied(db, "");
  const counts: ApplyCounts = { failures: 0, written: 0, unchanged: 0, kept: 0 };

  /** Decide for one item; true = write it now. */
  async function decide(
    key: string,
    next: unknown,
    equal: boolean,
    placeholder: boolean,
  ): Promise<boolean> {
    const fileHash = hashJson(next);
    const recorded = applied.get(key);
    if (equal) {
      counts.unchanged++;
      if (recorded?.hash !== fileHash) await recordApplied(db, key, fileHash, next);
      return false;
    }
    if (!placeholder && recorded?.hash === fileHash) {
      counts.kept++;
      return false;
    }
    if (!placeholder && !recorded) {
      counts.kept++;
      log("collections", `${key}: no record of an earlier apply, kept the database copy`);
      await recordApplied(db, key, fileHash, next);
      return false;
    }
    return true;
  }
  const done = (key: string, next: unknown) => recordApplied(db, key, hashJson(next), next);

  const vibeRows = await db.select().from(vibes);
  for (const [slug, next] of Object.entries(copy.vibes)) {
    const row = vibeRows.find((v) => v.slug === slug);
    if (!row) {
      counts.failures++;
      log("collections", `vibe not found: ${slug}`);
      continue;
    }
    const equal =
      row.name === next.name &&
      row.description === next.description &&
      row.heroCopy === next.heroCopy &&
      row.seoTitle === next.seoTitle &&
      row.seoDesc === next.seoDesc;
    const key = `vibe-copy:${slug}`;
    const placeholder = looksPlaceholder(row.description, row.heroCopy, row.seoTitle, row.seoDesc);
    if (!(await decide(key, next, equal, placeholder))) continue;
    try {
      await updateVibeCopy(db, row.id, next, actor);
      await done(key, next);
      counts.written++;
    } catch (error) {
      counts.failures++;
      log("collections", `FAILED vibe ${slug}: ${errorText(error)}`);
    }
  }

  const typeRows = await db.select().from(productTypes);
  for (const [slug, next] of Object.entries(copy.types)) {
    const row = typeRows.find((t) => t.slug === slug);
    if (!row) {
      counts.failures++;
      log("collections", `type not found: ${slug}`);
      continue;
    }
    const equal =
      row.name === next.name &&
      row.definition === next.definition &&
      row.seoTitle === next.seoTitle &&
      row.seoDesc === next.seoDesc;
    const key = `type-copy:${slug}`;
    const placeholder = looksPlaceholder(row.definition, row.seoTitle, row.seoDesc);
    if (!(await decide(key, next, equal, placeholder))) continue;
    try {
      await updateTypeCopy(db, row.id, { ...next, active: row.active }, actor);
      await done(key, next);
      counts.written++;
    } catch (error) {
      counts.failures++;
      log("collections", `FAILED type ${slug}: ${errorText(error)}`);
    }
  }
  log(
    "collections",
    `${counts.written} written, ${counts.unchanged} already up to date, ${counts.kept} kept as edited in admin`,
  );
  return counts;
}
