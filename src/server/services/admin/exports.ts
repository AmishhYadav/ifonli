import "server-only";

import { sql, type SQL } from "drizzle-orm";

import { rupeesNum, type XlsxSheet } from "@/lib/xlsx";
import { countedOrders } from "@/server/services/analytics/reports";
import type { DbClient } from "@/server/services/queries/shared";

import { buildOrderListWhere, type OrderListFilters } from "./orders";

/** Excel downloads for the admin Products and Orders screens. Money in rupees, times in India time. */

const num = (v: unknown): number => Number(v ?? 0);

/* -------------------------------------------------------------------------- */
/* Products                                                                   */
/* -------------------------------------------------------------------------- */

export interface ProductExportFilters {
  status?: "draft" | "active" | "archived";
  /** Product type slug. */
  type?: string;
  /** Vibe (collection) slug. */
  vibe?: string;
}

export async function productsWorkbook(db: DbClient, f: ProductExportFilters = {}): Promise<XlsxSheet[]> {
  const conds: SQL[] = [];
  if (f.status) conds.push(sql`p.status = ${f.status}`);
  if (f.type) conds.push(sql`t.slug = ${f.type}`);
  if (f.vibe) {
    conds.push(sql`exists (select 1 from product_vibes pv join vibes vb on vb.id = pv.vibe_id where pv.product_id = p.id and vb.slug = ${f.vibe})`);
  }
  const where = conds.length ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
  const rows = await db.execute<{
    name: string;
    slug: string;
    status: string;
    type: string;
    vibes: string | null;
    is_kit: boolean;
    hsn: string | null;
    gst_bp: number | null;
    sku: string;
    title: string;
    price: number;
    mrp: number;
    on_hand: number;
    low: number | null;
    sold: number;
    revenue: number;
    created: string;
    updated: string;
  }>(sql`
    SELECT p.name, p.slug, p.status::text AS status, t.name AS type,
           (SELECT string_agg(vb.name, ', ' ORDER BY vb.sort) FROM product_vibes pv JOIN vibes vb ON vb.id = pv.vibe_id WHERE pv.product_id = p.id) AS vibes,
           p.is_kit, p.hsn_code AS hsn, p.gst_rate_bp AS gst_bp,
           v.sku, v.title, v.price_paise::float8 AS price, v.mrp_paise::float8 AS mrp, v.stock_on_hand AS on_hand,
           v.low_stock_threshold AS low,
           COALESCE(s.units, 0)::int AS sold, COALESCE(s.revenue, 0)::float8 AS revenue,
           to_char(timezone('Asia/Kolkata', p.created_at), 'YYYY-MM-DD HH24:MI') AS created,
           to_char(timezone('Asia/Kolkata', p.updated_at), 'YYYY-MM-DD HH24:MI') AS updated
    FROM products p
    JOIN product_types t ON t.id = p.type_id
    JOIN variants v ON v.product_id = p.id
    LEFT JOIN (
      SELECT oi.variant_id, sum(oi.qty) AS units, sum(oi.line_total_paise) AS revenue
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE ${countedOrders()}
      GROUP BY oi.variant_id
    ) s ON s.variant_id = v.id
    ${where}
    ORDER BY p.name, v.position, v.sku
  `);

  return [
    {
      name: "Products",
      header: [
        "Product",
        "Slug",
        "Status",
        "Type",
        "Vibes",
        "Kit",
        "Variant",
        "SKU",
        "Price (INR)",
        "MRP (INR)",
        "Stock on hand",
        "Low stock threshold",
        "Units sold (all time)",
        "Sales (INR, all time)",
        "HSN code",
        "GST rate (%)",
        "Created (IST)",
        "Updated (IST)",
      ],
      rows: rows.map((r) => [
        r.name,
        r.slug,
        r.status,
        r.type,
        r.vibes ?? "",
        r.is_kit ? "Yes" : "No",
        r.title,
        r.sku,
        rupeesNum(num(r.price)),
        rupeesNum(num(r.mrp)),
        num(r.on_hand),
        r.low,
        num(r.sold),
        rupeesNum(num(r.revenue)),
        r.hsn ?? "",
        r.gst_bp === null ? null : num(r.gst_bp) / 100,
        r.created,
        r.updated,
      ]),
    },
  ];
}

/* -------------------------------------------------------------------------- */
/* Orders                                                                     */
/* -------------------------------------------------------------------------- */

export interface OrdersSummary {
  /** Every order matching the filters. */
  orders: number;
  /** Of those, the ones that count as sales (paid online or COD placed, not cancelled or refunded). */
  sales: number;
  /** Order totals of the sales. */
  revenuePaise: number;
  /** Refunds completed on those orders. */
  refundedPaise: number;
  aovPaise: number | null;
}

export async function getOrdersSummary(db: DbClient, f: OrderListFilters): Promise<OrdersSummary> {
  const where = buildOrderListWhere(f);
  const [row] = await db.execute<{ orders: number; sales: number; revenue: number; refunded: number }>(sql`
    SELECT count(*)::int AS orders,
           (count(*) FILTER (WHERE ${countedOrders()}))::int AS sales,
           COALESCE(sum(o.total_paise) FILTER (WHERE ${countedOrders()}), 0)::float8 AS revenue,
           COALESCE(sum((SELECT sum(r.amount_paise) FROM refunds r WHERE r.order_id = o.id AND r.status IN ('processed', 'manual'))), 0)::float8 AS refunded
    FROM orders o
    WHERE o.id IN (SELECT orders.id FROM orders ${where ? sql`WHERE ${where}` : sql``})
  `);
  const sales = num(row?.sales);
  const revenue = num(row?.revenue);
  return {
    orders: num(row?.orders),
    sales,
    revenuePaise: revenue,
    refundedPaise: num(row?.refunded),
    aovPaise: sales > 0 ? Math.round(revenue / sales) : null,
  };
}

const MAX_EXPORT_ORDERS = 50_000;

export async function ordersWorkbook(db: DbClient, f: OrderListFilters): Promise<XlsxSheet[]> {
  const where = buildOrderListWhere(f);
  const filter = where ? sql`WHERE ${where}` : sql``;
  const [summary, orderRows, itemRows] = await Promise.all([
    getOrdersSummary(db, f),
    db.execute<Record<string, string | number | null>>(sql`
      SELECT o.ref, to_char(timezone('Asia/Kolkata', o.placed_at), 'YYYY-MM-DD HH24:MI') AS placed,
             o.status::text AS status, o.payment_status::text AS payment, o.fulfillment_status::text AS fulfilment,
             o.payment_method::text AS method, o.shipping_address->>'name' AS name, o.email, o.phone,
             o.shipping_address->>'city' AS city, o.shipping_address->>'state' AS state, o.shipping_address->>'pincode' AS pincode,
             (SELECT sum(qty) FROM order_items oi WHERE oi.order_id = o.id)::int AS items,
             o.subtotal_paise::float8 AS subtotal, o.discount_paise::float8 AS discount, o.coupon_code AS coupon,
             o.shipping_paise::float8 AS shipping, o.cod_fee_paise::float8 AS cod_fee, o.tax_included_paise::float8 AS tax,
             o.total_paise::float8 AS total,
             (SELECT COALESCE(sum(r.amount_paise), 0) FROM refunds r WHERE r.order_id = o.id AND r.status IN ('processed', 'manual'))::float8 AS refunded,
             (${countedOrders()}) AS counted,
             to_char(timezone('Asia/Kolkata', o.paid_at), 'YYYY-MM-DD HH24:MI') AS paid
      FROM orders o
      WHERE o.id IN (SELECT orders.id FROM orders ${filter})
      ORDER BY o.placed_at DESC, o.id DESC
      LIMIT ${MAX_EXPORT_ORDERS}
    `),
    db.execute<Record<string, string | number | null>>(sql`
      SELECT o.ref, to_char(timezone('Asia/Kolkata', o.placed_at), 'YYYY-MM-DD HH24:MI') AS placed,
             oi.product_name AS product, oi.variant_title AS variant, oi.sku, oi.qty, oi.unit_price_paise::float8 AS unit, oi.line_total_paise::float8 AS line
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.id IN (SELECT orders.id FROM orders ${filter})
      ORDER BY o.placed_at DESC, o.id DESC
      LIMIT ${MAX_EXPORT_ORDERS * 4}
    `),
  ]);

  const filterText = [
    f.from || f.to ? `Dates ${f.from ?? "start"} to ${f.to ?? "today"}` : "All dates",
    f.status ? `status ${f.status}` : null,
    f.paymentStatus ? `payment ${f.paymentStatus}` : null,
    f.fulfillmentStatus ? `fulfilment ${f.fulfillmentStatus}` : null,
    f.method ? `method ${f.method}` : null,
    f.q ? `search "${f.q}"` : null,
  ]
    .filter(Boolean)
    .join(", ");

  return [
    {
      name: "Summary",
      header: ["Measure", "Value"],
      rows: [
        ["Filters", filterText],
        ["Orders", summary.orders],
        ["Sales (orders that count as sales)", summary.sales],
        ["Revenue (INR)", rupeesNum(summary.revenuePaise)],
        ["Average order value (INR)", summary.aovPaise === null ? null : rupeesNum(summary.aovPaise)],
        ["Refunds made (INR)", rupeesNum(summary.refundedPaise)],
        [],
        ["Sales are paid online orders plus COD orders placed, excluding cancelled and refunded ones. Times are India time."],
      ],
    },
    {
      name: "Orders",
      header: [
        "Order",
        "Placed (IST)",
        "Status",
        "Payment",
        "Fulfilment",
        "Method",
        "Customer",
        "Email",
        "Phone",
        "City",
        "State",
        "Pincode",
        "Items",
        "Subtotal (INR)",
        "Discount (INR)",
        "Coupon",
        "Shipping (INR)",
        "COD fee (INR)",
        "GST included (INR)",
        "Total (INR)",
        "Refunded (INR)",
        "Counts as sale",
        "Paid (IST)",
      ],
      rows: orderRows.map((r) => [
        r.ref,
        r.placed,
        r.status,
        r.payment,
        r.fulfilment,
        r.method === "cod" ? "Cash on delivery" : "Online",
        r.name,
        r.email,
        r.phone,
        r.city,
        r.state,
        r.pincode,
        num(r.items),
        rupeesNum(num(r.subtotal)),
        rupeesNum(num(r.discount)),
        r.coupon,
        rupeesNum(num(r.shipping)),
        rupeesNum(num(r.cod_fee)),
        rupeesNum(num(r.tax)),
        rupeesNum(num(r.total)),
        rupeesNum(num(r.refunded)),
        r.counted ? "Yes" : "No",
        r.paid,
      ]),
    },
    {
      name: "Line items",
      header: ["Order", "Placed (IST)", "Product", "Variant", "SKU", "Quantity", "Unit price (INR)", "Line total (INR)"],
      rows: itemRows.map((r) => [r.ref, r.placed, r.product, r.variant, r.sku, num(r.qty), rupeesNum(num(r.unit)), rupeesNum(num(r.line))]),
    },
  ];
}

