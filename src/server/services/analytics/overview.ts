import "server-only";

import { sql, type SQL } from "drizzle-orm";

import type { DbClient } from "@/server/services/queries/shared";

import { addDays, fillBuckets, rangeBounds, rangeDays, type Bucket, type DateRange } from "./dates";
import { countedOrders, getFunnel, getTopProducts, placedIn, type TopRow } from "./reports";
import type { FunnelStep } from "./funnel";
import { TRAFFIC_SOURCES, classifyTraffic, type TrafficSource } from "./traffic";

/**
 * The admin dashboard's analytics (Shopify-style overview, live view and report categories), for one
 * India-time date range, with the same-length period before it for comparison. "Sales" follow the
 * dashboard rule (see `countedOrders`). Visits come from the first-party `analytics_events` table: a
 * visit's device, location and source are read from its first page view.
 */

const num = (v: unknown): number => Number(v ?? 0);

export interface Breakdown {
  label: string;
  value: number;
  /** Secondary number (orders for a sales breakdown, sessions for a location...). */
  extra?: number;
}

export interface TrendPoint {
  bucket: string;
  /** Total sales (order totals) in paise. */
  salesPaise: number;
  orders: number;
  aovPaise: number | null;
  sessions: number;
  /** Sessions with a purchase. */
  convertedSessions: number;
  conversionRate: number | null;
  firstTimeOrders: number;
  returningOrders: number;
}

export interface SalesBreakdown {
  /** Items value, GST included (our prices include tax). */
  grossPaise: number;
  discountPaise: number;
  /** Refunds completed in the range (by refund date). */
  returnsPaise: number;
  /** gross - discounts - returns */
  netPaise: number;
  shippingPaise: number;
  codFeePaise: number;
  /** GST included in the order totals (already inside gross; shown for information). */
  taxPaise: number;
  /** net + shipping + COD fees */
  totalPaise: number;
}

export interface Kpis {
  salesPaise: number;
  orders: number;
  aovPaise: number | null;
  sessions: number;
  conversionRate: number | null;
  returningCustomerRate: number | null;
}

export interface FulfilmentStats {
  placed: number;
  fulfilled: number;
  unfulfilled: number;
  delivered: number;
  returned: number;
  /** returned (incl. RTO) / shipped or later, 0..1 */
  returnRate: number | null;
  /** Placed to first "shipped", hours. */
  avgHoursToShip: number | null;
  /** Shipped to delivered, hours. */
  avgHoursToDeliver: number | null;
  cancelled: number;
}

export interface AcquisitionStats {
  sessions: number;
  pageviews: number;
  /** Sessions with a single page view, 0..1 */
  bounceRate: number | null;
  avgSessionSeconds: number | null;
  pagesPerSession: number | null;
}

export interface CustomerStats {
  customers: number;
  newCustomers: number;
  returningCustomers: number;
  /** Customers in the range with 2+ orders ever / customers in the range. */
  repeatPurchaseRate: number | null;
  /** Average lifetime sales of customers who ordered in the range. */
  avgLifetimePaise: number | null;
  avgOrdersPerCustomer: number | null;
  /** Average days between consecutive orders of repeat customers. */
  avgDaysBetweenOrders: number | null;
}

export interface InventoryRow {
  name: string;
  sku: string;
  onHand: number;
  sold: number;
  /** sold / (sold + onHand), 0..1 */
  sellThrough: number | null;
  perDay: number;
  /** onHand / perDay, null when nothing sold. */
  daysLeft: number | null;
  valuePaise: number;
}

export interface MarketingRow {
  campaign: string;
  source: string;
  sessions: number;
  orders: number;
  salesPaise: number;
}

export interface SearchRow {
  term: string;
  searches: number;
  /** Searches of this term that found nothing. */
  noResults: number;
}

export interface LiveView {
  visitorsNow: number;
  todaySessions: number;
  todayOrders: number;
  todaySalesPaise: number;
  activeCarts: number;
  checkingOut: number;
  purchased: number;
  locations: Breakdown[];
}

export interface StoreOverview {
  range: DateRange;
  previous: DateRange;
  bucket: Bucket;
  kpis: Kpis;
  previousKpis: Kpis;
  trend: TrendPoint[];
  /** The previous period's trend, aligned by position to `trend`. */
  previousTrend: TrendPoint[];
  breakdown: SalesBreakdown;
  salesByChannel: Breakdown[];
  topProductsByUnits: TopRow[];
  funnel: FunnelStep[];
  sessionsByCountry: Breakdown[];
  sessionsByRegion: Breakdown[];
  sessionsByCity: Breakdown[];
  sessionsByDevice: Breakdown[];
  sessionsBySource: Breakdown[];
  sessionsBySocial: Breakdown[];
  salesBySource: Breakdown[];
  topLandingPages: Breakdown[];
  ordersByState: Breakdown[];
  ordersByCity: Breakdown[];
  salesByCoupon: Breakdown[];
  fulfilment: FulfilmentStats;
  acquisition: AcquisitionStats;
  customers: CustomerStats;
  marketing: MarketingRow[];
  searches: SearchRow[];
  inventory: InventoryRow[];
  /** Pending cash-on-delivery to collect (all time, still open). */
  codPendingPaise: number;
}

/** The same number of days immediately before `range`. */
export function previousRange(range: DateRange): DateRange {
  const days = rangeDays(range);
  return { from: addDays(range.from, -days), to: addDays(range.from, -1) };
}

const bounds = (range: DateRange) => {
  const { start, end } = rangeBounds(range);
  return { start: start.toISOString(), end: end.toISOString() };
};

const bucketExpr = (col: SQL, bucket: Bucket): SQL =>
  bucket === "day"
    ? sql`to_char(timezone('Asia/Kolkata', ${col}), 'YYYY-MM-DD')`
    : sql`to_char(date_trunc('week', timezone('Asia/Kolkata', ${col})), 'YYYY-MM-DD')`;

/** Customer identity across orders: the account, else the e-mail. */
const CUSTOMER_KEY = sql`coalesce(o.user_id, lower(o.email))`;

/* ------------------------------------------------------------------------------------------------ */

async function trend(db: DbClient, range: DateRange, bucket: Bucket): Promise<TrendPoint[]> {
  const { start, end } = bounds(range);
  const [orderRows, sessionRows] = await Promise.all([
    db.execute<{ bucket: string; orders: number; sales: number; first: number }>(sql`
      WITH ranked AS (
        SELECT o.placed_at, o.total_paise,
               row_number() OVER (PARTITION BY ${CUSTOMER_KEY} ORDER BY o.placed_at, o.id) AS nth
        FROM orders o
        WHERE ${countedOrders()} AND o.placed_at < ${end}::timestamptz
      )
      SELECT ${bucketExpr(sql`placed_at`, bucket)} AS bucket, count(*)::int AS orders,
             COALESCE(sum(total_paise), 0)::float8 AS sales,
             (count(*) FILTER (WHERE nth = 1))::int AS first
      FROM ranked
      WHERE placed_at >= ${start}::timestamptz
      GROUP BY 1
    `),
    db.execute<{ bucket: string; sessions: number; converted: number }>(sql`
      SELECT ${bucketExpr(sql`first_ts`, bucket)} AS bucket, count(*)::int AS sessions,
             (count(*) FILTER (WHERE bought))::int AS converted
      FROM (
        SELECT session_id, min(ts) FILTER (WHERE event = 'page_view') AS first_ts, bool_or(event = 'purchase') AS bought
        FROM analytics_events
        WHERE ts >= ${start}::timestamptz AND ts < ${end}::timestamptz AND event IN ('page_view', 'purchase')
        GROUP BY session_id
      ) s
      WHERE first_ts IS NOT NULL
      GROUP BY 1
    `),
  ]);
  const sessions = new Map(sessionRows.map((r) => [r.bucket, r]));
  const points = orderRows.map((r) => r.bucket);
  for (const k of sessions.keys()) if (!points.includes(k)) points.push(k);
  const byOrder = new Map(orderRows.map((r) => [r.bucket, r]));
  const rows: TrendPoint[] = points.map((b) => {
    const o = byOrder.get(b);
    const s = sessions.get(b);
    const orders = num(o?.orders);
    const sales = num(o?.sales);
    const sess = num(s?.sessions);
    const conv = num(s?.converted);
    return {
      bucket: b,
      salesPaise: sales,
      orders,
      aovPaise: orders > 0 ? Math.round(sales / orders) : null,
      sessions: sess,
      convertedSessions: conv,
      conversionRate: sess > 0 ? conv / sess : null,
      firstTimeOrders: num(o?.first),
      returningOrders: orders - num(o?.first),
    };
  });
  return fillBuckets(range, bucket, rows, (b) => ({
    bucket: b,
    salesPaise: 0,
    orders: 0,
    aovPaise: null,
    sessions: 0,
    convertedSessions: 0,
    conversionRate: null,
    firstTimeOrders: 0,
    returningOrders: 0,
  }));
}

function kpisFrom(points: readonly TrendPoint[]): Kpis {
  const sales = points.reduce((n, p) => n + p.salesPaise, 0);
  const orders = points.reduce((n, p) => n + p.orders, 0);
  const sessions = points.reduce((n, p) => n + p.sessions, 0);
  const converted = points.reduce((n, p) => n + p.convertedSessions, 0);
  const returning = points.reduce((n, p) => n + p.returningOrders, 0);
  return {
    salesPaise: sales,
    orders,
    aovPaise: orders > 0 ? Math.round(sales / orders) : null,
    sessions,
    conversionRate: sessions > 0 ? converted / sessions : null,
    returningCustomerRate: orders > 0 ? returning / orders : null,
  };
}

async function salesBreakdown(db: DbClient, range: DateRange): Promise<SalesBreakdown> {
  const { start, end } = bounds(range);
  const [[o], [r]] = await Promise.all([
    db.execute<{ gross: number; discount: number; shipping: number; cod: number; tax: number }>(sql`
      SELECT COALESCE(sum(o.subtotal_paise), 0)::float8 AS gross, COALESCE(sum(o.discount_paise), 0)::float8 AS discount,
             COALESCE(sum(o.shipping_paise), 0)::float8 AS shipping, COALESCE(sum(o.cod_fee_paise), 0)::float8 AS cod,
             COALESCE(sum(o.tax_included_paise), 0)::float8 AS tax
      FROM orders o
      WHERE ${countedOrders()} AND ${placedIn(range)}
    `),
    db.execute<{ refunded: number }>(sql`
      SELECT COALESCE(sum(amount_paise), 0)::float8 AS refunded
      FROM refunds
      WHERE status IN ('processed', 'manual') AND updated_at >= ${start}::timestamptz AND updated_at < ${end}::timestamptz
    `),
  ]);
  const gross = num(o?.gross);
  const discount = num(o?.discount);
  const returns = num(r?.refunded);
  const net = gross - discount - returns;
  const shipping = num(o?.shipping);
  const cod = num(o?.cod);
  return {
    grossPaise: gross,
    discountPaise: discount,
    returnsPaise: returns,
    netPaise: net,
    shippingPaise: shipping,
    codFeePaise: cod,
    taxPaise: num(o?.tax),
    totalPaise: net + shipping + cod,
  };
}

async function groupOrders(db: DbClient, range: DateRange, key: SQL, limit = 20): Promise<Breakdown[]> {
  const rows = await db.execute<{ k: string | null; sales: number; orders: number }>(sql`
    SELECT ${key} AS k, COALESCE(sum(o.total_paise), 0)::float8 AS sales, count(*)::int AS orders
    FROM orders o
    WHERE ${countedOrders()} AND ${placedIn(range)}
    GROUP BY 1
    ORDER BY 2 DESC, 3 DESC
    LIMIT ${limit}
  `);
  return rows.map((r) => ({ label: r.k?.trim() || "Unknown", value: num(r.sales), extra: num(r.orders) }));
}

/** First page view of every visit that started in the range. */
const LANDINGS = (start: string, end: string) => sql`
  SELECT DISTINCT ON (session_id) session_id, ts, path, meta
  FROM analytics_events
  WHERE event = 'page_view' AND ts >= ${start}::timestamptz AND ts < ${end}::timestamptz
  ORDER BY session_id, ts
`;

async function groupLandings(db: DbClient, range: DateRange, key: SQL, limit = 15): Promise<Breakdown[]> {
  const { start, end } = bounds(range);
  const rows = await db.execute<{ k: string | null; n: number }>(sql`
    SELECT ${key} AS k, count(*)::int AS n
    FROM (${LANDINGS(start, end)}) l
    GROUP BY 1
    ORDER BY 2 DESC, 1
    LIMIT ${limit}
  `);
  return rows.map((r) => ({ label: r.k?.trim() || "Unknown", value: num(r.n) }));
}

async function trafficSources(db: DbClient, range: DateRange) {
  const { start, end } = bounds(range);
  const rows = await db.execute<{ ref: string | null; us: string | null; um: string | null; n: number; orders: number; sales: number }>(sql`
    WITH l AS (${LANDINGS(start, end)}),
    p AS (
      SELECT session_id, count(*)::int AS orders, COALESCE(sum(value), 0)::float8 AS sales
      FROM analytics_events
      WHERE event = 'purchase' AND ts >= ${start}::timestamptz AND ts < ${end}::timestamptz
      GROUP BY session_id
    )
    SELECT l.meta->>'ref' AS ref, l.meta->>'utm_s' AS us, l.meta->>'utm_m' AS um, count(*)::int AS n,
           COALESCE(sum(p.orders), 0)::int AS orders, COALESCE(sum(p.sales), 0)::float8 AS sales
    FROM l LEFT JOIN p ON p.session_id = l.session_id
    GROUP BY 1, 2, 3
  `);
  const bySource = new Map<TrafficSource, { sessions: number; orders: number; sales: number }>(
    TRAFFIC_SOURCES.map((s) => [s, { sessions: 0, orders: 0, sales: 0 }]),
  );
  const social = new Map<string, number>();
  for (const r of rows) {
    const c = classifyTraffic({ ref: r.ref, utmSource: r.us, utmMedium: r.um });
    const agg = bySource.get(c.source)!;
    agg.sessions += num(r.n);
    agg.orders += num(r.orders);
    agg.sales += num(r.sales);
    if (c.source === "Social" || (c.source === "Paid" && c.detail)) {
      const name = c.detail ?? "Other";
      social.set(name, (social.get(name) ?? 0) + num(r.n));
    }
  }
  const sessionsBySource = [...bySource.entries()]
    .map(([label, v]) => ({ label, value: v.sessions, extra: v.orders }))
    .filter((b) => b.value > 0)
    .sort((a, b) => b.value - a.value);
  const salesBySource = [...bySource.entries()]
    .map(([label, v]) => ({ label, value: v.sales, extra: v.orders }))
    .filter((b) => b.value > 0)
    .sort((a, b) => b.value - a.value);
  const sessionsBySocial = [...social.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  return { sessionsBySource, salesBySource, sessionsBySocial };
}

async function marketing(db: DbClient, range: DateRange): Promise<MarketingRow[]> {
  const { start, end } = bounds(range);
  const rows = await db.execute<{ c: string | null; s: string | null; sessions: number; orders: number; sales: number }>(sql`
    WITH l AS (${LANDINGS(start, end)}),
    p AS (
      SELECT session_id, count(*)::int AS orders, COALESCE(sum(value), 0)::float8 AS sales
      FROM analytics_events
      WHERE event = 'purchase' AND ts >= ${start}::timestamptz AND ts < ${end}::timestamptz
      GROUP BY session_id
    )
    SELECT l.meta->>'utm_c' AS c, l.meta->>'utm_s' AS s, count(*)::int AS sessions,
           COALESCE(sum(p.orders), 0)::int AS orders, COALESCE(sum(p.sales), 0)::float8 AS sales
    FROM l LEFT JOIN p ON p.session_id = l.session_id
    WHERE coalesce(l.meta->>'utm_c', l.meta->>'utm_s') IS NOT NULL
    GROUP BY 1, 2
    ORDER BY sales DESC, sessions DESC
    LIMIT 25
  `);
  return rows.map((r) => ({
    campaign: r.c || "(no campaign name)",
    source: r.s || "-",
    sessions: num(r.sessions),
    orders: num(r.orders),
    salesPaise: num(r.sales),
  }));
}

async function acquisition(db: DbClient, range: DateRange): Promise<AcquisitionStats> {
  const { start, end } = bounds(range);
  const [row] = await db.execute<{ sessions: number; pageviews: number; bounces: number; secs: number | null }>(sql`
    SELECT count(*)::int AS sessions, COALESCE(sum(pv), 0)::int AS pageviews,
           (count(*) FILTER (WHERE pv = 1))::int AS bounces,
           avg(extract(epoch FROM (last_ts - first_ts)))::float8 AS secs
    FROM (
      SELECT session_id, count(*) FILTER (WHERE event = 'page_view') AS pv, min(ts) AS first_ts, max(ts) AS last_ts
      FROM analytics_events
      WHERE ts >= ${start}::timestamptz AND ts < ${end}::timestamptz
      GROUP BY session_id
      HAVING count(*) FILTER (WHERE event = 'page_view') > 0
    ) s
  `);
  const sessions = num(row?.sessions);
  return {
    sessions,
    pageviews: num(row?.pageviews),
    bounceRate: sessions > 0 ? num(row?.bounces) / sessions : null,
    avgSessionSeconds: row?.secs === null || row?.secs === undefined ? null : Math.round(num(row.secs)),
    pagesPerSession: sessions > 0 ? num(row?.pageviews) / sessions : null,
  };
}

async function fulfilment(db: DbClient, range: DateRange): Promise<FulfilmentStats> {
  const [row] = await db.execute<Record<string, number | null>>(sql`
    WITH o AS (
      SELECT o.id, o.placed_at, o.status, o.fulfillment_status AS fs
      FROM orders o
      WHERE ${placedIn(range)} AND o.status <> 'pending_payment' AND o.status <> 'expired'
    ),
    ev AS (
      -- Courier shipment times when recorded, else the first status change to shipped / delivered.
      SELECT o.id AS order_id,
             coalesce(
               (SELECT min(sh.shipped_at) FROM shipments sh WHERE sh.order_id = o.id),
               (SELECT min(e.created_at) FROM order_events e WHERE e.order_id = o.id AND e.type = 'fulfillment_changed' AND e.to_value = 'shipped')
             ) AS shipped_at,
             coalesce(
               (SELECT min(sh.delivered_at) FROM shipments sh WHERE sh.order_id = o.id),
               (SELECT min(e.created_at) FROM order_events e WHERE e.order_id = o.id AND e.type = 'fulfillment_changed' AND e.to_value = 'delivered')
             ) AS delivered_at
      FROM o
    )
    SELECT count(*)::int AS placed,
           (count(*) FILTER (WHERE o.status = 'cancelled'))::int AS cancelled,
           (count(*) FILTER (WHERE o.status <> 'cancelled' AND o.fs IN ('unfulfilled', 'packed')))::int AS unfulfilled,
           (count(*) FILTER (WHERE o.fs IN ('shipped', 'out_for_delivery', 'delivered', 'rto', 'returned')))::int AS fulfilled,
           (count(*) FILTER (WHERE o.fs = 'delivered'))::int AS delivered,
           (count(*) FILTER (WHERE o.fs IN ('rto', 'returned')))::int AS returned,
           avg(extract(epoch FROM (ev.shipped_at - o.placed_at)) / 3600)::float8 AS ship_h,
           avg(extract(epoch FROM (ev.delivered_at - ev.shipped_at)) / 3600)
             FILTER (WHERE ev.delivered_at > ev.shipped_at)::float8 AS deliver_h
    FROM o LEFT JOIN ev ON ev.order_id = o.id
  `);
  const fulfilled = num(row?.fulfilled);
  const returned = num(row?.returned);
  const h = (v: unknown) => (v === null || v === undefined ? null : Math.round(num(v) * 10) / 10);
  return {
    placed: num(row?.placed),
    cancelled: num(row?.cancelled),
    unfulfilled: num(row?.unfulfilled),
    fulfilled,
    delivered: num(row?.delivered),
    returned,
    returnRate: fulfilled > 0 ? returned / fulfilled : null,
    avgHoursToShip: h(row?.ship_h),
    avgHoursToDeliver: h(row?.deliver_h),
  };
}

async function customers(db: DbClient, range: DateRange): Promise<CustomerStats> {
  const { start, end } = bounds(range);
  const [row] = await db.execute<Record<string, number | null>>(sql`
    WITH all_orders AS (
      SELECT ${CUSTOMER_KEY} AS k, o.placed_at, o.total_paise,
             lag(o.placed_at) OVER (PARTITION BY ${CUSTOMER_KEY} ORDER BY o.placed_at, o.id) AS prev_at
      FROM orders o
      WHERE ${countedOrders()} AND o.placed_at < ${end}::timestamptz
    ),
    per AS (
      SELECT k, min(placed_at) AS first_at, count(*) AS n, sum(total_paise) AS lifetime,
             bool_or(placed_at >= ${start}::timestamptz) AS active
      FROM all_orders
      GROUP BY k
    )
    SELECT (count(*) FILTER (WHERE active))::int AS customers,
           (count(*) FILTER (WHERE active AND first_at >= ${start}::timestamptz))::int AS new_customers,
           (count(*) FILTER (WHERE active AND n >= 2))::int AS repeaters,
           (avg(lifetime) FILTER (WHERE active))::float8 AS avg_lifetime,
           (avg(n) FILTER (WHERE active))::float8 AS avg_orders,
           (SELECT avg(extract(epoch FROM (placed_at - prev_at)) / 86400)::float8
              FROM all_orders WHERE prev_at IS NOT NULL AND placed_at >= ${start}::timestamptz) AS gap_days
    FROM per
  `);
  const total = num(row?.customers);
  const newC = num(row?.new_customers);
  const nullable = (v: unknown, digits = 1) =>
    v === null || v === undefined ? null : Math.round(num(v) * 10 ** digits) / 10 ** digits;
  return {
    customers: total,
    newCustomers: newC,
    returningCustomers: total - newC,
    repeatPurchaseRate: total > 0 ? num(row?.repeaters) / total : null,
    avgLifetimePaise: row?.avg_lifetime === null || row?.avg_lifetime === undefined ? null : Math.round(num(row.avg_lifetime)),
    avgOrdersPerCustomer: nullable(row?.avg_orders, 2),
    avgDaysBetweenOrders: nullable(row?.gap_days),
  };
}

async function searches(db: DbClient, range: DateRange): Promise<SearchRow[]> {
  const { start, end } = bounds(range);
  const rows = await db.execute<{ term: string; n: number; none: number }>(sql`
    SELECT lower(meta->>'q') AS term, count(*)::int AS n, (count(*) FILTER (WHERE value = 0))::int AS none
    FROM analytics_events
    WHERE event = 'search' AND ts >= ${start}::timestamptz AND ts < ${end}::timestamptz AND coalesce(meta->>'q', '') <> ''
    GROUP BY 1
    ORDER BY 2 DESC, 1
    LIMIT 20
  `);
  return rows.map((r) => ({ term: r.term, searches: num(r.n), noResults: num(r.none) }));
}

async function inventory(db: DbClient, range: DateRange): Promise<InventoryRow[]> {
  const days = Math.max(1, rangeDays(range));
  const rows = await db.execute<{ name: string; sku: string; on_hand: number; sold: number; price: number }>(sql`
    SELECT p.name || CASE WHEN v.title <> '' AND v.title <> 'Default' THEN ' · ' || v.title ELSE '' END AS name,
           v.sku, v.stock_on_hand AS on_hand, v.price_paise::float8 AS price,
           COALESCE((
             SELECT sum(oi.qty) FROM order_items oi JOIN orders o ON o.id = oi.order_id
             WHERE oi.variant_id = v.id AND ${countedOrders()} AND ${placedIn(range)}
           ), 0)::int AS sold
    FROM variants v JOIN products p ON p.id = v.product_id
    WHERE p.status = 'active'
    ORDER BY sold DESC, on_hand ASC, name
    LIMIT 200
  `);
  return rows.map((r) => {
    const onHand = num(r.on_hand);
    const sold = num(r.sold);
    const perDay = sold / days;
    return {
      name: r.name,
      sku: r.sku,
      onHand,
      sold,
      sellThrough: sold + onHand > 0 ? sold / (sold + onHand) : null,
      perDay: Math.round(perDay * 100) / 100,
      daysLeft: perDay > 0 ? Math.round(onHand / perDay) : null,
      valuePaise: onHand * num(r.price),
    };
  });
}

/* ------------------------------------------------------------------------------------------------ */

export async function getStoreOverview(db: DbClient, range: DateRange, bucket: Bucket): Promise<StoreOverview> {
  const previous = previousRange(range);
  const landing = (key: SQL, limit?: number) => groupLandings(db, range, key, limit);

  const [
    current,
    prior,
    breakdown,
    salesByChannel,
    top,
    funnel,
    sessionsByCountry,
    sessionsByRegion,
    sessionsByCity,
    sessionsByDevice,
    traffic,
    topLandingPages,
    ordersByState,
    ordersByCity,
    salesByCoupon,
    fulfil,
    acq,
    cust,
    mkt,
    search,
    inv,
    [cod],
  ] = await Promise.all([
    trend(db, range, bucket),
    trend(db, previous, bucket),
    salesBreakdown(db, range),
    groupOrders(db, range, sql`CASE o.payment_method WHEN 'cod' THEN 'Cash on delivery' ELSE 'Online (prepaid)' END`),
    getTopProducts(db, range, 50),
    getFunnel(db, range),
    landing(sql`l.meta->>'cc'`),
    landing(sql`nullif(concat_ws(', ', l.meta->>'rg', l.meta->>'cc'), '')`),
    landing(sql`nullif(concat_ws(', ', l.meta->>'city', l.meta->>'rg'), '')`),
    landing(sql`l.meta->>'dev'`),
    trafficSources(db, range),
    landing(sql`l.path`, 15),
    groupOrders(db, range, sql`initcap(trim(o.shipping_address->>'state'))`, 40),
    groupOrders(db, range, sql`initcap(trim(o.shipping_address->>'city'))`, 20),
    groupOrders(db, range, sql`coalesce(upper(o.coupon_code), 'No code')`, 20),
    fulfilment(db, range),
    acquisition(db, range),
    customers(db, range),
    marketing(db, range),
    searches(db, range),
    inventory(db, range),
    db.execute<{ due: number }>(sql`
      SELECT COALESCE(sum(total_paise), 0)::float8 AS due FROM orders
      WHERE payment_status = 'cod_pending' AND status IN ('confirmed', 'processing', 'completed')
    `),
  ]);

  const topProductsByUnits = [...top].sort((a, b) => b.units - a.units || b.revenuePaise - a.revenuePaise).slice(0, 10);

  return {
    range,
    previous,
    bucket,
    kpis: kpisFrom(current),
    previousKpis: kpisFrom(prior),
    trend: current,
    previousTrend: prior,
    breakdown,
    salesByChannel,
    topProductsByUnits,
    funnel,
    sessionsByCountry,
    sessionsByRegion,
    sessionsByCity,
    sessionsByDevice,
    sessionsBySource: traffic.sessionsBySource,
    sessionsBySocial: traffic.sessionsBySocial,
    salesBySource: traffic.salesBySource,
    topLandingPages,
    ordersByState,
    ordersByCity,
    salesByCoupon,
    fulfilment: fulfil,
    acquisition: acq,
    customers: cust,
    marketing: mkt,
    searches: search,
    inventory: inv,
    codPendingPaise: num(cod?.due),
  };
}

/* ------------------------------------------------------------------------------------------------ */

/** Real-time pulse: visitors in the last 5 minutes, the cart funnel of the last 10, and today's totals. */
export async function getLiveView(db: DbClient, now: Date, todayStart: Date): Promise<LiveView> {
  const five = new Date(now.getTime() - 5 * 60_000).toISOString();
  const ten = new Date(now.getTime() - 10 * 60_000).toISOString();
  const thirty = new Date(now.getTime() - 30 * 60_000).toISOString();
  const today = todayStart.toISOString();
  const until = now.toISOString();
  const [[visitors], [funnel], [day], locations] = await Promise.all([
    db.execute<{ n: number }>(sql`
      SELECT count(DISTINCT session_id)::int AS n FROM analytics_events WHERE ts >= ${five}::timestamptz AND ts <= ${until}::timestamptz AND event <> 'purchase_item'
    `),
    db.execute<{ carts: number; checkout: number; purchased: number }>(sql`
      SELECT (count(*) FILTER (WHERE cart AND NOT checkout AND NOT bought))::int AS carts,
             (count(*) FILTER (WHERE checkout AND NOT bought))::int AS checkout,
             (count(*) FILTER (WHERE bought))::int AS purchased
      FROM (
        SELECT session_id, bool_or(event = 'add_to_cart') AS cart,
               bool_or(event IN ('begin_checkout', 'add_shipping_info', 'add_payment_info')) AS checkout,
               bool_or(event = 'purchase') AS bought
        FROM analytics_events
        WHERE ts >= ${ten}::timestamptz AND ts <= ${until}::timestamptz
        GROUP BY session_id
      ) s
    `),
    db.execute<{ sessions: number; orders: number; sales: number }>(sql`
      SELECT (SELECT count(DISTINCT session_id) FROM analytics_events WHERE event = 'page_view' AND ts >= ${today}::timestamptz AND ts <= ${until}::timestamptz)::int AS sessions,
             count(*)::int AS orders, COALESCE(sum(o.total_paise), 0)::float8 AS sales
      FROM orders o
      WHERE ${countedOrders()} AND o.placed_at >= ${today}::timestamptz AND o.placed_at <= ${until}::timestamptz
    `),
    db.execute<{ k: string | null; n: number }>(sql`
      SELECT nullif(concat_ws(', ', city, cc), '') AS k, count(*)::int AS n
      FROM (
        SELECT session_id, max(meta->>'city') AS city, max(meta->>'cc') AS cc
        FROM analytics_events
        WHERE event = 'page_view' AND ts >= ${thirty}::timestamptz AND ts <= ${until}::timestamptz
        GROUP BY session_id
      ) s
      GROUP BY 1 ORDER BY 2 DESC LIMIT 8
    `),
  ]);
  return {
    visitorsNow: num(visitors?.n),
    todaySessions: num(day?.sessions),
    todayOrders: num(day?.orders),
    todaySalesPaise: num(day?.sales),
    activeCarts: num(funnel?.carts),
    checkingOut: num(funnel?.checkout),
    purchased: num(funnel?.purchased),
    locations: locations.map((r) => ({ label: r.k || "Unknown", value: num(r.n) })),
  };
}

/** Relative change, `null` when there is nothing to compare with. */
export function change(current: number | null, before: number | null): number | null {
  if (current === null || before === null || before === 0) return null;
  return (current - before) / Math.abs(before);
}

/** "2d 4h" / "5h" / "35m" for a duration in hours. */
export function formatHours(hours: number | null): string {
  if (hours === null) return "-";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
  if (hours < 48) return `${Math.round(hours)}h`;
  const d = Math.floor(hours / 24);
  const h = Math.round(hours - d * 24);
  return h ? `${d}d ${h}h` : `${d}d`;
}

/** "3m 20s" for seconds. */
export function formatSeconds(secs: number | null): string {
  if (secs === null) return "-";
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  return `${m}m ${secs % 60}s`;
}

