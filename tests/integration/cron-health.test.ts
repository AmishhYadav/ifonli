import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getDb } from "@/server/db";
import { cronHeartbeats } from "@/server/db/schema";
import { readCronHealth, recordCronSuccess } from "@/server/services/cron-heartbeat";

const db = () => getDb();
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));

describe("cron heartbeats", () => {
  it("records the last success per job and upserts", async () => {
    await recordCronSuccess(db(), "cleanup", minutesAgo(10));
    await recordCronSuccess(db(), "cleanup", minutesAgo(1));
    const rows = await db().select().from(cronHeartbeats).where(eq(cronHeartbeats.name, "cleanup"));
    expect(rows).toHaveLength(1);
    expect(Date.now() - rows[0]!.lastSuccessAt.getTime()).toBeLessThan(2 * 60_000);
  });

  it("is healthy before any job has ever reported (fresh environment)", async () => {
    expect(await readCronHealth(db())).toEqual({ ok: true, stale: [] });
  });

  it("flags a watched job silent for over 30 minutes, or one that never reported once another did", async () => {
    await recordCronSuccess(db(), "release-reservations", minutesAgo(5));
    expect(await readCronHealth(db())).toEqual({ ok: false, stale: ["notify-retry"] });
    await recordCronSuccess(db(), "notify-retry", minutesAgo(31));
    expect(await readCronHealth(db())).toEqual({ ok: false, stale: ["notify-retry"] });
    await recordCronSuccess(db(), "notify-retry", minutesAgo(29));
    expect(await readCronHealth(db())).toEqual({ ok: true, stale: [] });
    // unwatched jobs never matter
    await recordCronSuccess(db(), "cleanup", minutesAgo(3 * 24 * 60));
    expect((await readCronHealth(db())).ok).toBe(true);
  });
});

describe("cron routes record a heartbeat; /api/health reports a silent scheduler", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("CRON_SECRET", "s3cret-for-tests");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("a successful release-reservations run is recorded; a rejected one is not", async () => {
    const { GET } = await import("@/app/api/cron/release-reservations/route");
    expect((await GET(new Request("http://localhost/api/cron/release-reservations"))).status).toBe(401);
    expect(await db().select().from(cronHeartbeats)).toHaveLength(0);
    const ok = await GET(
      new Request("http://localhost/api/cron/release-reservations", { headers: { authorization: "Bearer s3cret-for-tests" } }),
    );
    expect(ok.status).toBe(200);
    expect((await db().select().from(cronHeartbeats)).map((r) => r.name)).toEqual(["release-reservations"]);
  });

  it("health is 200 normally and 503 'degraded' with cron 'stale' when a watched job is overdue, without leaking names", async () => {
    const healthy = await (await import("@/app/api/health/route")).GET();
    expect(healthy.status).toBe(200);
    expect(await healthy.json()).toMatchObject({ status: "ok", db: "ok", cron: "ok" });

    await recordCronSuccess(db(), "release-reservations", minutesAgo(2));
    await recordCronSuccess(db(), "notify-retry", minutesAgo(45));
    vi.resetModules(); // drops the route's 5 s memo
    const stale = await (await import("@/app/api/health/route")).GET();
    expect(stale.status).toBe(503);
    const body = await stale.json();
    expect(body).toMatchObject({ status: "degraded", db: "ok", cron: "stale" });
    expect(JSON.stringify(body)).not.toMatch(/notify-retry|release-reservations/i);
  });
});
