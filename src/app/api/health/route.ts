import { sql } from "drizzle-orm";
import { connection } from "next/server";

import { getDb } from "@/server/db";
import { readCronHealth } from "@/server/services/cron-heartbeat";

/**
 * GET /api/health: liveness + database reachability for uptime monitors (point UptimeRobot / Better
 * Stack / Vercel checks here). Exposes no secrets or data: only status, DB round-trip time and the
 * short release id. 200 when the database answers inside the timeout and the scheduled jobs are running,
 * 503 otherwise ("cron": "stale" means the external scheduler stopped calling the 5-minute jobs: a
 * dead-man signal; the job names stay internal). Never cached.
 * The result is memoised for a few seconds per instance so a monitor (or an attacker) cannot turn
 * this route into a database load generator.
 */
const DB_TIMEOUT_MS = 2000;
const MEMO_MS = 5000;
const HEADERS = { "Cache-Control": "no-store, max-age=0", "X-Robots-Tag": "noindex" } as const;

interface Probe {
  ok: boolean;
  /** False when a watched cron job has been silent for too long. */
  cronOk: boolean;
  ms: number;
  at: number;
}
let memo: Probe | null = null;

async function probeDatabase(): Promise<Probe> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const cronOk = await Promise.race([
      (async () => {
        await getDb().execute(sql`select 1`);
        // An unreadable heartbeat table (mid-migration) must not take the whole check down.
        return readCronHealth(getDb()).then((h) => h.ok, () => true);
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), DB_TIMEOUT_MS);
      }),
    ]);
    return { ok: true, cronOk, ms: Date.now() - started, at: Date.now() };
  } catch {
    return { ok: false, cronOk: true, ms: Date.now() - started, at: Date.now() };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function GET(): Promise<Response> {
  await connection(); // never prerender: this must run per request
  if (!memo || Date.now() - memo.at > MEMO_MS) memo = await probeDatabase();
  const release = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null;
  const healthy = memo.ok && memo.cronOk;
  return Response.json(
    {
      status: healthy ? "ok" : "degraded",
      db: memo.ok ? "ok" : "down",
      cron: memo.cronOk ? "ok" : "stale",
      dbMs: memo.ms,
      release,
      time: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503, headers: HEADERS },
  );
}
