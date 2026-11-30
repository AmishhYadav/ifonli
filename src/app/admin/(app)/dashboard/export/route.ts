import { buildXlsx, xlsxResponse } from "@/lib/xlsx";
import { ForbiddenError, requireAdmin } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { istDateString } from "@/server/domain/ist";
import { istDayStart, parseDateRange, rangeDays, type Bucket } from "@/server/services/analytics/dates";
import { getLiveView, getStoreOverview } from "@/server/services/analytics/overview";
import { overviewWorkbook } from "@/server/services/analytics/overview-xlsx";

/** The dashboard for `?from=&to=&bucket=` as an Excel workbook, one sheet per chart. Needs dashboard:view. */
export async function GET(request: Request) {
  let session;
  try {
    session = await requireAdmin("dashboard:view", { denied: "throw" });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    throw error;
  }
  const url = new URL(request.url);
  const now = new Date();
  const range = parseDateRange(Object.fromEntries(url.searchParams), now);
  const b = url.searchParams.get("bucket");
  const bucket: Bucket = b === "week" || b === "day" ? b : rangeDays(range) > 92 ? "week" : "day";
  const db = getDb();
  const [overview, live] = await Promise.all([
    getStoreOverview(db, range, bucket),
    getLiveView(db, now, istDayStart(istDateString(now))),
  ]);
  console.info(`[admin] dashboard export ${range.from}..${range.to} by ${session.user.id}`);
  return xlsxResponse(buildXlsx(overviewWorkbook(overview, live, now)), `ifonli-dashboard-${range.from}_to_${range.to}.xlsx`);
}
