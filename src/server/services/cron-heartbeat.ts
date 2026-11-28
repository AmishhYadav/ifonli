import "server-only";

import { inArray } from "drizzle-orm";

import { cronHeartbeats } from "@/server/db/schema";

import type { DbClient } from "./queries/shared";

/** Cron routes (src/app/api/cron/<name>). */
export type CronJob =
  | "release-reservations"
  | "notify-retry"
  | "reconcile-payments"
  | "analytics-rollup"
  | "low-stock-digest"
  | "cleanup";

/** The 5-minute jobs /api/health watches, and how long they may be silent before health reports "degraded". */
export const WATCHED_CRON_JOBS: readonly CronJob[] = ["release-reservations", "notify-retry"];
export const CRON_STALE_AFTER_MS = 30 * 60_000;

/**
 * Records that a cron job just finished successfully. Best effort: a failure to record must never fail
 * the job itself (and the table may not exist yet while a deploy is migrating).
 */
export async function recordCronSuccess(db: DbClient, job: CronJob, now: Date = new Date()): Promise<void> {
  try {
    await db
      .insert(cronHeartbeats)
      .values({ name: job, lastSuccessAt: now })
      .onConflictDoUpdate({ target: cronHeartbeats.name, set: { lastSuccessAt: now } });
  } catch {
    // intentionally silent: the heartbeat is a diagnostic, not part of the job
  }
}

export interface CronHealth {
  /** True when every watched job has run successfully within `CRON_STALE_AFTER_MS`. */
  ok: boolean;
  /** Watched jobs that are overdue. */
  stale: CronJob[];
}

/**
 * Compares the recorded heartbeats with the clock. While NO watched job has ever recorded anything the answer
 * is "ok" (a fresh environment, or a deploy the scheduler has not reached yet, must not look broken); once
 * any watched job has reported, a watched job that is silent for 30 minutes (or never reported) is stale.
 */
export function evaluateCronHealth(
  rows: readonly { name: string; lastSuccessAt: Date }[],
  now: Date,
  jobs: readonly CronJob[] = WATCHED_CRON_JOBS,
): CronHealth {
  if (rows.length === 0) return { ok: true, stale: [] };
  const last = new Map(rows.map((r) => [r.name, r.lastSuccessAt.getTime()]));
  const stale = jobs.filter((j) => {
    const at = last.get(j);
    return at === undefined || now.getTime() - at > CRON_STALE_AFTER_MS;
  });
  return { ok: stale.length === 0, stale };
}

export async function readCronHealth(db: DbClient, now: Date = new Date()): Promise<CronHealth> {
  const rows = await db
    .select({ name: cronHeartbeats.name, lastSuccessAt: cronHeartbeats.lastSuccessAt })
    .from(cronHeartbeats)
    .where(inArray(cronHeartbeats.name, [...WATCHED_CRON_JOBS]));
  return evaluateCronHealth(rows, now);
}
