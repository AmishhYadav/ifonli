import { rupeesNum, type XlsxSheet } from "@/lib/xlsx";

import type { Breakdown, LiveView, StoreOverview } from "./overview";

/** The dashboard as an Excel workbook (pure): one sheet per chart or table. Money in rupees, rates in %. */

const pct = (r: number | null) => (r === null ? null : Math.round(r * 10000) / 100);

const moneySheet = (name: string, label: string, rows: readonly Breakdown[]): XlsxSheet => ({
  name,
  header: [label, "Sales (INR)", "Orders"],
  rows: rows.map((r) => [r.label, rupeesNum(r.value), r.extra ?? null]),
});

const countSheet = (name: string, label: string, rows: readonly Breakdown[], unit = "Sessions"): XlsxSheet => {
  const total = rows.reduce((n, r) => n + r.value, 0);
  return {
    name,
    header: [label, unit, "Share (%)"],
    rows: rows.map((r) => [r.label, r.value, total > 0 ? Math.round((r.value / total) * 10000) / 100 : null]),
  };
};

export function overviewWorkbook(o: StoreOverview, live: LiveView, generatedAt: Date): XlsxSheet[] {
  const k = o.kpis;
  const p = o.previousKpis;
  const b = o.breakdown;
  const f = o.fulfilment;
  const c = o.customers;
  const a = o.acquisition;
  const step = (key: string) => o.funnel.find((s) => s.key === key)?.count ?? 0;

  return [
    {
      name: "Summary",
      header: ["Measure", `${o.range.from} to ${o.range.to}`, `Previous (${o.previous.from} to ${o.previous.to})`],
      rows: [
        ["Total sales (INR)", rupeesNum(k.salesPaise), rupeesNum(p.salesPaise)],
        ["Orders", k.orders, p.orders],
        ["Average order value (INR)", k.aovPaise === null ? null : rupeesNum(k.aovPaise), p.aovPaise === null ? null : rupeesNum(p.aovPaise)],
        ["Online store sessions", k.sessions, p.sessions],
        ["Conversion rate (%)", pct(k.conversionRate), pct(p.conversionRate)],
        ["Returning customer rate (%)", pct(k.returningCustomerRate), pct(p.returningCustomerRate)],
        [],
        ["Generated", generatedAt.toISOString()],
        ["Days are India time (IST). Sales are paid online orders plus COD orders placed, excluding cancelled and refunded ones."],
      ],
    },
    {
      name: "Over time",
      header: [
        o.bucket === "day" ? "Day" : "Week starting (Monday)",
        "Total sales (INR)",
        "Orders",
        "Average order value (INR)",
        "Sessions",
        "Converted sessions",
        "Conversion rate (%)",
        "First-time orders",
        "Returning orders",
        "Previous period sales (INR)",
        "Previous period orders",
        "Previous period sessions",
      ],
      rows: o.trend.map((t, i) => {
        const prev = o.previousTrend[i];
        return [
          t.bucket,
          rupeesNum(t.salesPaise),
          t.orders,
          t.aovPaise === null ? null : rupeesNum(t.aovPaise),
          t.sessions,
          t.convertedSessions,
          pct(t.conversionRate),
          t.firstTimeOrders,
          t.returningOrders,
          prev ? rupeesNum(prev.salesPaise) : null,
          prev?.orders ?? null,
          prev?.sessions ?? null,
        ];
      }),
    },
    {
      name: "Sales breakdown",
      header: ["Line", "Amount (INR)"],
      rows: [
        ["Gross sales", rupeesNum(b.grossPaise)],
        ["Discounts", -rupeesNum(b.discountPaise)],
        ["Returns (refunds made)", -rupeesNum(b.returnsPaise)],
        ["Net sales", rupeesNum(b.netPaise)],
        ["Shipping charges", rupeesNum(b.shippingPaise)],
        ["Cash on delivery fees", rupeesNum(b.codFeePaise)],
        ["Total sales", rupeesNum(b.totalPaise)],
        ["GST included above", rupeesNum(b.taxPaise)],
        ["COD pending collection (all dates)", rupeesNum(o.codPendingPaise)],
      ],
    },
    moneySheet("Sales by channel", "Channel", o.salesByChannel),
    {
      name: "Top products",
      header: ["Product", "Units sold", "Orders", "Sales (INR)"],
      rows: o.topProductsByUnits.map((r) => [r.name, r.units, r.orders, rupeesNum(r.revenuePaise)]),
    },
    moneySheet("Sales by state", "State", o.ordersByState),
    moneySheet("Sales by city", "City", o.ordersByCity),
    moneySheet("Sales by discount", "Discount code", o.salesByCoupon),
    {
      name: "Fulfilment",
      header: ["Measure", "Value"],
      rows: [
        ["Orders placed", f.placed],
        ["Fulfilled (shipped or later)", f.fulfilled],
        ["Unfulfilled", f.unfulfilled],
        ["Delivered", f.delivered],
        ["Cancelled", f.cancelled],
        ["Returned or RTO", f.returned],
        ["Return rate (%)", pct(f.returnRate)],
        ["Average hours to ship", f.avgHoursToShip],
        ["Average hours to deliver", f.avgHoursToDeliver],
      ],
    },
    {
      name: "Acquisition",
      header: ["Measure", "Value"],
      rows: [
        ["Sessions", a.sessions],
        ["Page views", a.pageviews],
        ["Bounce rate (%)", pct(a.bounceRate)],
        ["Average session (seconds)", a.avgSessionSeconds],
        ["Pages per session", a.pagesPerSession === null ? null : Math.round(a.pagesPerSession * 100) / 100],
      ],
    },
    countSheet("Traffic source", "Source", o.sessionsBySource),
    countSheet("Social source", "Social site", o.sessionsBySocial),
    countSheet("Device type", "Device", o.sessionsByDevice),
    countSheet("Landing pages", "Page", o.topLandingPages),
    countSheet("Sessions by country", "Country", o.sessionsByCountry),
    countSheet("Sessions by region", "Region", o.sessionsByRegion),
    countSheet("Sessions by city", "City", o.sessionsByCity),
    {
      name: "Conversion funnel",
      header: ["Step", "Sessions", "Of all sessions (%)", "Of previous step (%)", "Dropped"],
      rows: [
        ...o.funnel.map((s) => [s.label, s.count, pct(s.ofStart), pct(s.ofPrevious), s.dropped]),
        [],
        ["Add-to-cart rate (%)", step("sessions") > 0 ? pct(step("cart") / step("sessions")) : null],
        ["Checkout completion (%)", step("checkout") > 0 ? pct(step("purchase") / step("checkout")) : null],
      ],
    },
    {
      name: "Searches",
      header: ["Search term", "Searches", "No results"],
      rows: o.searches.map((s) => [s.term, s.searches, s.noResults]),
    },
    {
      name: "Customers",
      header: ["Measure", "Value"],
      rows: [
        ["Customers who ordered", c.customers],
        ["New customers", c.newCustomers],
        ["Returning customers", c.returningCustomers],
        ["Repeat purchase rate (%)", pct(c.repeatPurchaseRate)],
        ["Average lifetime value (INR)", c.avgLifetimePaise === null ? null : rupeesNum(c.avgLifetimePaise)],
        ["Orders per customer", c.avgOrdersPerCustomer],
        ["Average days between orders", c.avgDaysBetweenOrders],
      ],
    },
    {
      name: "Inventory",
      header: ["Product", "SKU", "On hand", "Sold in range", "Sell-through (%)", "Sold per day", "Days of stock left", "Stock value at price (INR)"],
      rows: o.inventory.map((r) => [r.name, r.sku, r.onHand, r.sold, pct(r.sellThrough), r.perDay, r.daysLeft, rupeesNum(r.valuePaise)]),
    },
    moneySheet("Sales by source", "Traffic source", o.salesBySource),
    {
      name: "Campaigns",
      header: ["Campaign", "Source", "Sessions", "Orders", "Sales (INR)"],
      rows: o.marketing.map((m) => [m.campaign, m.source, m.sessions, m.orders, rupeesNum(m.salesPaise)]),
    },
    {
      name: "Live view",
      header: ["Measure", "Value"],
      rows: [
        ["Visitors right now (last 5 minutes)", live.visitorsNow],
        ["Sessions today", live.todaySessions],
        ["Orders today", live.todayOrders],
        ["Sales today (INR)", rupeesNum(live.todaySalesPaise)],
        ["Active carts (last 10 minutes)", live.activeCarts],
        ["Checking out (last 10 minutes)", live.checkingOut],
        ["Purchased (last 10 minutes)", live.purchased],
        [],
        ["Captured at", generatedAt.toISOString()],
      ],
    },
  ];
}
