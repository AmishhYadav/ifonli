import { captureException } from "@/lib/monitoring/sentry";
import { getDb } from "@/server/db";
import { cleanupHousekeeping } from "@/server/payments/cleanup";
import { cronUnauthorized, isCronAuthorized } from "@/server/payments/cron-auth";
import { safeErrorSummary } from "@/lib/safe-error";
import { recordCronSuccess } from "@/server/services/cron-heartbeat";

export const maxDuration = 120;

/**
 * Daily housekeeping: expired carts, old processed webhook events, stale rate-limit windows, delivered
 * e-mails, expired sessions and sign-in codes, and the personal-data retention steps
 * (`services/retention.ts`: closed contact messages, closed support cases, orphaned support photos).
 */
export async function GET(req: Request): Promise<Response> {
  if (!isCronAuthorized(req)) return cronUnauthorized();
  try {
    const result = await cleanupHousekeeping(getDb());
    await recordCronSuccess(getDb(), "cleanup");
    return Response.json({ ok: true, ...result });
  } catch (e) {
    console.error("cleanup failed", safeErrorSummary(e));
    await captureException(e, { source: "cron", route: "/api/cron/cleanup" });
    return Response.json({ ok: false }, { status: 500 });
  }
}
