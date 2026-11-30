import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildXlsx } from "@/lib/xlsx";
import { getDb } from "@/server/db";
import { analyticsEvents, orders, user } from "@/server/db/schema";
import { MockPaymentProvider } from "@/server/payments/mock";
import { setPaymentProvider } from "@/server/payments/registry";
import { cancelOrder } from "@/server/services/admin/orders";
import { getOrdersSummary, ordersWorkbook, productsWorkbook } from "@/server/services/admin/exports";
import { getLiveView, getStoreOverview, previousRange } from "@/server/services/analytics/overview";
import { overviewWorkbook } from "@/server/services/analytics/overview-xlsx";

import { seedCatalogFixture, type Fixture } from "./catalog-fixture";
import { configureCommerce, placeCodOrder, placePaidOrder, seedCommerceReference } from "./helpers/factories";

const db = () => getDb();
const owner = { id: "owner-1", role: "owner" };
let f: Fixture;
let provider: MockPaymentProvider;

beforeEach(async () => {
  provider = new MockPaymentProvider({ deterministic: true });
  setPaymentProvider(provider);
  await db().insert(user).values({ id: "owner-1", name: "Owner", email: "owner@example.com", role: "owner" });
  f = await seedCatalogFixture();
  await seedCommerceReference();
  await configureCommerce();
});
afterEach(() => setPaymentProvider(null));

const placedAt = (orderId: string, at: string) => db().update(orders).set({ placedAt: new Date(at) }).where(eq(orders.id, orderId));
const RANGE = { from: "2026-11-01", to: "2026-11-03" };

async function seed() {
  const early = await placeCodOrder([{ variantId: f.variants.skull!, qty: 1 }]);
  await placedAt(early.order.orderId, "2026-10-30T06:00:00Z"); // previous period
  const a = await placeCodOrder([{ variantId: f.variants.cat!, qty: 2 }]);
  await placedAt(a.order.orderId, "2026-11-01T06:00:00Z");
  const b = await placePaidOrder(provider, [{ variantId: f.variants.skull!, qty: 3 }]);
  await placedAt(b.order.orderId, "2026-11-03T05:00:00Z");
  const cancelled = await placeCodOrder([{ variantId: f.variants.ghost!, qty: 1 }]);
  await placedAt(cancelled.order.orderId, "2026-11-02T06:00:00Z");
  await cancelOrder(db(), cancelled.order.orderId, { reason: "test" }, owner, provider);

  const ev = (sessionId: string, event: string, ts: string, extra: Partial<typeof analyticsEvents.$inferInsert> = {}) => ({
    sessionId,
    event,
    ts: new Date(ts),
    ...extra,
  });
  await db()
    .insert(analyticsEvents)
    .values([
      ev("s-insta-000000001", "page_view", "2026-11-01T05:00:00Z", {
        path: "/",
        meta: { dev: "Mobile", ref: "l.instagram.com", utm_s: "instagram", utm_m: "social", utm_c: "diwali", cc: "IN", rg: "MH", city: "Mumbai" },
      }),
      ev("s-insta-000000001", "page_view", "2026-11-01T05:01:00Z", { path: "/products/x", meta: { dev: "Mobile" } }),
      ev("s-insta-000000001", "add_to_cart", "2026-11-01T05:02:00Z"),
      ev("s-insta-000000001", "begin_checkout", "2026-11-01T05:03:00Z"),
      ev("s-insta-000000001", "purchase", "2026-11-01T05:04:00Z", { value: a.order.totalPaise, meta: { orderId: a.order.orderId } }),
      ev("s-google-00000001", "page_view", "2026-11-02T05:00:00Z", {
        path: "/vibes/chaos",
        meta: { dev: "Desktop", ref: "google.com", cc: "IN", rg: "KA", city: "Bengaluru" },
      }),
      ev("s-google-00000001", "search", "2026-11-02T05:01:00Z", { value: 0, meta: { q: "unicorn" } }),
      ev("s-direct-00000001", "page_view", "2026-11-03T05:00:00Z", { path: "/", meta: { dev: "Desktop" } }),
      ev("s-old-0000000001", "page_view", "2026-10-31T05:00:00Z", { path: "/", meta: { dev: "Mobile" } }),
    ]);
  return { early, a, b, cancelled };
}

describe("store overview", () => {
  it("computes the headline numbers, trend and comparison", async () => {
    const o = await seed();
    const r = await getStoreOverview(db(), RANGE, "day");
    expect(r.previous).toEqual(previousRange(RANGE));
    expect(r.previous).toEqual({ from: "2026-10-29", to: "2026-10-31" });
    expect(r.kpis.orders).toBe(2);
    expect(r.kpis.salesPaise).toBe(o.a.order.totalPaise + o.b.order.totalPaise);
    expect(r.kpis.sessions).toBe(3);
    expect(r.kpis.conversionRate).toBeCloseTo(1 / 3);
    // Every factory order uses the same customer e-mail: the 30 Oct one was the first.
    expect(r.kpis.returningCustomerRate).toBe(1);
    expect(r.previousKpis.orders).toBe(1);
    expect(r.previousKpis.sessions).toBe(1);
    expect(r.trend.map((p) => p.bucket)).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"]);
    expect(r.trend.map((p) => p.orders)).toEqual([1, 0, 1]);
    expect(r.trend.map((p) => p.sessions)).toEqual([1, 1, 1]);
    expect(r.previousTrend).toHaveLength(3);

    expect(r.breakdown.grossPaise - r.breakdown.discountPaise + r.breakdown.shippingPaise + r.breakdown.codFeePaise).toBe(r.kpis.salesPaise);
    expect(r.salesByChannel.map((c) => c.label).sort()).toEqual(["Cash on delivery", "Online (prepaid)"]);
    expect(r.topProductsByUnits[0]!.units).toBe(3);

    expect(r.sessionsByDevice).toEqual(expect.arrayContaining([{ label: "Desktop", value: 2 }, { label: "Mobile", value: 1 }]));
    expect(r.sessionsBySource.find((s) => s.label === "Social")).toMatchObject({ value: 1, extra: 1 });
    expect(r.sessionsBySource.find((s) => s.label === "Search")?.value).toBe(1);
    expect(r.sessionsBySource.find((s) => s.label === "Direct")?.value).toBe(1);
    expect(r.sessionsBySocial).toEqual([{ label: "Instagram", value: 1 }]);
    expect(r.salesBySource).toEqual([{ label: "Social", value: o.a.order.totalPaise, extra: 1 }]);
    expect(r.marketing).toEqual([{ campaign: "diwali", source: "instagram", sessions: 1, orders: 1, salesPaise: o.a.order.totalPaise }]);
    expect(r.topLandingPages[0]).toEqual({ label: "/", value: 2 });
    expect(r.sessionsByCountry).toEqual(expect.arrayContaining([{ label: "IN", value: 2 }, { label: "Unknown", value: 1 }]));
    expect(r.sessionsByCity.map((c) => c.label)).toEqual(expect.arrayContaining(["Mumbai, MH", "Bengaluru, KA"]));
    expect(r.searches).toEqual([{ term: "unicorn", searches: 1, noResults: 1 }]);

    expect(r.acquisition.sessions).toBe(3);
    expect(r.acquisition.pageviews).toBe(4);
    expect(r.acquisition.bounceRate).toBeCloseTo(2 / 3);
    expect(r.fulfilment.placed).toBe(3);
    expect(r.fulfilment.cancelled).toBe(1);
    expect(r.fulfilment.unfulfilled).toBe(2);
    expect(r.customers.customers).toBe(1);
    expect(r.customers.newCustomers).toBe(0);
    expect(r.customers.repeatPurchaseRate).toBe(1);
    expect(r.inventory.find((i) => i.sold === 3)).toBeTruthy();
    expect(r.codPendingPaise).toBeGreaterThan(0);

    const week = await getStoreOverview(db(), RANGE, "week");
    expect(week.trend.map((p) => p.bucket)).toEqual(["2026-10-26", "2026-11-02"]);

    const live = await getLiveView(db(), new Date("2026-11-01T05:05:00Z"), new Date("2026-10-31T18:30:00Z"));
    expect(live.visitorsNow).toBe(1);
    expect(live.purchased).toBe(1);
    expect(live.todayOrders).toBe(0); // order A is placed at 06:00 UTC, after this "now"
    const later = await getLiveView(db(), new Date("2026-11-01T06:01:00Z"), new Date("2026-10-31T18:30:00Z"));
    expect(later.todayOrders).toBe(1);
    expect(later.todaySalesPaise).toBe(o.a.order.totalPaise);
    expect(later.visitorsNow).toBe(0);
    expect(live.locations).toEqual([{ label: "Mumbai, IN", value: 1 }]);

    const bytes = buildXlsx(overviewWorkbook(r, live, new Date()));
    expect(bytes.length).toBeGreaterThan(1000);
  });

  it("works on an empty store", async () => {
    const r = await getStoreOverview(db(), RANGE, "day");
    expect(r.kpis).toEqual({ salesPaise: 0, orders: 0, aovPaise: null, sessions: 0, conversionRate: null, returningCustomerRate: null });
    expect(r.fulfilment.returnRate).toBeNull();
    expect(r.customers.avgLifetimePaise).toBeNull();
  });
});

describe("admin Excel exports", () => {
  it("summarises and exports orders with the list filters", async () => {
    const o = await seed();
    const s = await getOrdersSummary(db(), { from: "2026-11-01", to: "2026-11-03" });
    expect(s.orders).toBe(3);
    expect(s.sales).toBe(2);
    expect(s.revenuePaise).toBe(o.a.order.totalPaise + o.b.order.totalPaise);
    const all = await getOrdersSummary(db(), {});
    expect(all.orders).toBe(4);
    const cod = await getOrdersSummary(db(), { method: "cod", status: "cancelled" });
    expect(cod.orders).toBe(1);
    expect(cod.sales).toBe(0);

    const sheets = await ordersWorkbook(db(), { from: "2026-11-01", to: "2026-11-03" });
    expect(sheets.map((x) => x.name)).toEqual(["Summary", "Orders", "Line items"]);
    expect(sheets[1]!.rows).toHaveLength(3);
    expect(sheets[2]!.rows.length).toBe(3);
  });

  it("exports every product variant", async () => {
    await seed();
    const [sheet] = await productsWorkbook(db());
    expect(sheet!.rows.length).toBeGreaterThanOrEqual(4);
    const skull = sheet!.rows.find((r) => r[13] !== 0 && r[12] === 4);
    expect(skull).toBeTruthy();
    const active = await productsWorkbook(db(), { status: "archived" });
    expect(active[0]!.rows.length).toBeLessThan(sheet!.rows.length);
  });
});
