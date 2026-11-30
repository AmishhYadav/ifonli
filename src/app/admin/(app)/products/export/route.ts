import { buildXlsx, xlsxResponse } from "@/lib/xlsx";
import { ForbiddenError, requireAdmin } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { istDateString } from "@/server/domain/ist";
import { productsWorkbook, type ProductExportFilters } from "@/server/services/admin/exports";

const STATUSES = ["draft", "active", "archived"] as const;
const SLUG = /^[a-z0-9-]{1,64}$/;

/** Every product variant as an Excel sheet (same status / type / collection filters as the list). Needs product:view. */
export async function GET(request: Request) {
  let session;
  try {
    session = await requireAdmin("product:view", { denied: "throw" });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    throw error;
  }
  const sp = new URL(request.url).searchParams;
  const status = sp.get("status");
  const type = sp.get("type");
  const vibe = sp.get("collection");
  const filters: ProductExportFilters = {
    status: (STATUSES as readonly string[]).includes(status ?? "") ? (status as ProductExportFilters["status"]) : undefined,
    type: type && SLUG.test(type) ? type : undefined,
    vibe: vibe && SLUG.test(vibe) ? vibe : undefined,
  };
  const sheets = await productsWorkbook(getDb(), filters);
  console.info(`[admin] products export by ${session.user.id}: ${sheets[0]?.rows.length ?? 0} rows`);
  return xlsxResponse(buildXlsx(sheets), `ifonli-products-${istDateString(new Date())}.xlsx`);
}
