import { buildXlsx, xlsxResponse } from "@/lib/xlsx";
import { ForbiddenError, requireAdmin } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { istDateString } from "@/server/domain/ist";
import { ordersWorkbook } from "@/server/services/admin/exports";

import { parseOrderFilters } from "../filters";

/** The orders matching the list's filters as an Excel workbook (summary, orders, line items). Needs order:view. */
export async function GET(request: Request) {
  let session;
  try {
    session = await requireAdmin("order:view", { denied: "throw" });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    throw error;
  }
  const filters = parseOrderFilters(Object.fromEntries(new URL(request.url).searchParams));
  const sheets = await ordersWorkbook(getDb(), filters);
  console.info(`[admin] orders export by ${session.user.id}: ${sheets[1]?.rows.length ?? 0} orders`);
  const span = filters.from || filters.to ? `${filters.from ?? "start"}_to_${filters.to ?? istDateString(new Date())}` : istDateString(new Date());
  return xlsxResponse(buildXlsx(sheets), `ifonli-orders-${span}.xlsx`);
}
