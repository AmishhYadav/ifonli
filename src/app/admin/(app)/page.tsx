import type { Metadata } from "next";
import { Download, LifeBuoy, PackageCheck, Radio, Warehouse } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AutoRefresh } from "@/components/admin/analytics/AutoRefresh";
import { BarList } from "@/components/admin/analytics/BarList";
import { DateRangeForm } from "@/components/admin/analytics/DateRangeForm";
import { KpiCard } from "@/components/admin/analytics/KpiCard";
import { LineChart } from "@/components/admin/analytics/LineChart";
import { ReportCard, SimpleTable } from "@/components/admin/analytics/ReportParts";
import { StackedBarChart } from "@/components/admin/analytics/StackedBarChart";
import { HeaderArt } from "@/components/admin/dashboard/HeaderArt";
import { StatCard } from "@/components/admin/dashboard/StatCard";
import { NAV_ITEMS, hrefFor } from "@/components/admin/nav";
import { FulfilmentBadge, OrderStatusBadge, PaymentStatusBadge, formatDateTime } from "@/components/admin/orders/status";
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, PageHeader, cn, inputClasses } from "@/components/admin/ui";
import { formatINR } from "@/lib/money";
import { can } from "@/server/auth/permissions";
import { requireAdmin } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { istDateString } from "@/server/domain/ist";
import { getDashboardStats, type DashboardAnomaly } from "@/server/services/admin/dashboard";
import { istDayStart, parseDateRange, rangeDays, type Bucket } from "@/server/services/analytics/dates";
import { formatPercent } from "@/server/services/analytics/funnel";
import {
  change,
  formatHours,
  formatSeconds,
  getLiveView,
  getStoreOverview,
  type Breakdown,
} from "@/server/services/analytics/overview";

/** Session-gated and dynamic: exempt from instant-navigation validation (see admin/layout.tsx). */
export const instant = false;

export const metadata: Metadata = { title: "Dashboard" };

const ANOMALY_LABEL: Record<DashboardAnomaly["kind"], string> = {
  duplicate_payment: "Duplicate payment awaiting refund",
  late_capture_refund: "Late payment awaiting refund",
  refund_pending: "Refund pending for over 30 minutes",
  refund_failed: "Refund failed at the provider",
};

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const count = (n: number) => n.toLocaleString("en-IN");
const inr = (paise: number) => formatINR(Math.round(paise));

const moneyItems = (rows: readonly Breakdown[]) =>
  rows.map((r) => ({
    key: r.label,
    label: r.label,
    value: r.value,
    display: `${inr(r.value)}${r.extra !== undefined ? ` · ${count(r.extra)} order${r.extra === 1 ? "" : "s"}` : ""}`,
  }));
const countItems = (rows: readonly Breakdown[], unit = "sessions") =>
  rows.map((r) => ({ key: r.label, label: r.label, value: r.value, display: `${count(r.value)} ${unit}` }));

function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="mt-8 scroll-mt-20">
      <h2 id={`${id}-h`} className="font-admin-display text-lg font-bold tracking-tight text-admin-ink">
        {title}
      </h2>
      {description ? <p className="mt-0.5 text-[13px] text-admin-ink-muted">{description}</p> : null}
      <div className="mt-3 grid gap-5">{children}</div>
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-admin-border bg-admin-surface p-3">
      <p className="text-xs text-admin-ink-muted">{label}</p>
      <p className="tabular mt-1 text-lg font-semibold text-admin-ink">{value}</p>
      {hint ? <p className="mt-0.5 text-[11px] text-admin-ink-faint">{hint}</p> : null}
    </div>
  );
}

const SECTIONS = [
  ["overview", "Overview"],
  ["live", "Live view"],
  ["sales", "Sales"],
  ["orders", "Orders"],
  ["acquisition", "Acquisition"],
  ["behaviour", "Behaviour"],
  ["customers", "Customers"],
  ["finances", "Finances"],
  ["inventory", "Inventory"],
  ["marketing", "Marketing"],
  ["activity", "Activity"],
] as const;

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireAdmin();
  if (!can(session.user.role, "dashboard:view")) {
    // Fulfilment staff land on their first module instead of an empty dashboard.
    const first = NAV_ITEMS.find((i) => can(session.user.role, i.permission));
    redirect(first ? hrefFor(first) : "/admin/forbidden");
  }
  const sp = await searchParams;
  const now = new Date();
  const today = istDateString(now);
  const range = parseDateRange(sp, now);
  const requested = one(sp.bucket);
  const bucket: Bucket = requested === "week" || requested === "day" ? requested : rangeDays(range) > 92 ? "week" : "day";
  const db = getDb();

  const [stats, o, live] = await Promise.all([
    getDashboardStats(db, { withActivity: can(session.user.role, "audit:view"), now }),
    getStoreOverview(db, range, bucket),
    getLiveView(db, now, istDayStart(today)),
  ]);
  const a = stats.anomalies;
  const anomalyCount = a.duplicateOrLate + a.pendingRefunds + a.failedRefunds;
  const k = o.kpis;
  const pk = o.previousKpis;
  const labels = o.trend.map((p) => p.bucket);
  const prevName = `Previous period (${o.previous.from} to ${o.previous.to})`;
  const prevValues = <T,>(pick: (p: (typeof o.trend)[number]) => T) => o.trend.map((_, i) => (o.previousTrend[i] ? pick(o.previousTrend[i]!) : null));
  const qs = new URLSearchParams({ from: range.from, to: range.to, bucket });
  const b = o.breakdown;
  const f = o.fulfilment;
  const c = o.customers;
  const acq = o.acquisition;
  const step = (key: string) => o.funnel.find((s) => s.key === key)?.count ?? 0;
  const sessionsTotal = step("sessions");

  return (
    <>
      <AutoRefresh seconds={60} />
      <div className="relative">
        <HeaderArt />
        <PageHeader
          className="relative"
          title="Dashboard"
          description="Sales are paid online orders plus cash-on-delivery orders placed, excluding cancelled and refunded ones. Days are India time. Changes compare with the same number of days just before."
          actions={
            <Button asChild variant="outline">
              <a href={`/admin/dashboard/export?${qs}`} download>
                <Download aria-hidden />
                Download Excel
              </a>
            </Button>
          }
        />
      </div>

      <DateRangeForm
        action="/admin"
        range={range}
        today={today}
        extra={
          <div className="flex flex-col gap-1">
            <label htmlFor="range-bucket" className="text-xs text-admin-ink-muted">
              Group by
            </label>
            <select
              id="range-bucket"
              name="bucket"
              defaultValue={bucket}
              className={`${inputClasses} w-28`}
            >
              <option value="day">Day</option>
              <option value="week">Week</option>
            </select>
          </div>
        }
      />

      <nav aria-label="Dashboard sections" className="-mx-1 mb-4 flex gap-1 overflow-x-auto pb-1 text-[13px]">
        {SECTIONS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="shrink-0 rounded-full border border-admin-border px-3 py-1 text-admin-ink-muted hover:border-admin-primary hover:text-admin-primary">
            {label}
          </a>
        ))}
      </nav>

      <section id="overview" aria-label="Headline numbers" className="admin-stagger-fade grid scroll-mt-20 grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <KpiCard label="Total sales" value={inr(k.salesPaise)} change={change(k.salesPaise, pk.salesPaise)} />
        <KpiCard label="Orders" value={count(k.orders)} change={change(k.orders, pk.orders)} />
        <KpiCard label="Average order value" value={k.aovPaise === null ? "-" : inr(k.aovPaise)} change={change(k.aovPaise, pk.aovPaise)} />
        <KpiCard label="Online store sessions" value={count(k.sessions)} change={change(k.sessions, pk.sessions)} />
        <KpiCard label="Conversion rate" value={formatPercent(k.conversionRate, 2)} change={change(k.conversionRate, pk.conversionRate)} />
        <KpiCard
          label="Returning customer rate"
          value={formatPercent(k.returningCustomerRate)}
          change={change(k.returningCustomerRate, pk.returningCustomerRate)}
        />
      </section>

      <section aria-label="Needs attention" className="admin-stagger-fade mt-3 grid grid-cols-2 gap-3 lg:mt-4 lg:grid-cols-4 lg:gap-4">
        <StatCard
          icon={PackageCheck}
          label="Awaiting fulfilment"
          value={String(stats.awaitingFulfilment.total)}
          hint={`${stats.awaitingFulfilment.unfulfilled} to pack · ${stats.awaitingFulfilment.packed} packed`}
          href="/admin/orders?fulfilment=unfulfilled"
          tone={stats.awaitingFulfilment.total > 0 ? "warning" : undefined}
        />
        <StatCard
          icon={Warehouse}
          label="Low / out of stock"
          value={`${stats.lowStock} / ${stats.outOfStock}`}
          hint="Variants"
          href="/admin/inventory?filter=low"
          tone={stats.outOfStock > 0 ? "danger" : stats.lowStock > 0 ? "warning" : undefined}
        />
        <StatCard
          icon={LifeBuoy}
          label="Open support cases"
          value={String(stats.openSupportCases)}
          hint="Open or in progress"
          href="/admin/support?tab=cases"
          tone={stats.openSupportCases > 0 ? "warning" : undefined}
        />
        <StatCard label="Cash on delivery to collect" value={inr(o.codPendingPaise)} hint="Open COD orders, all dates" />
      </section>

      {/* ---------------------------------------------------------------- Live view */}
      <Section id="live" title="Live view" description="Refreshes every minute while this page is open.">
        <Card>
          <CardContent className="grid gap-5 pt-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-admin-border bg-admin-surface p-3">
                  <p className="flex items-center gap-1.5 text-xs text-admin-ink-muted">
                    <Radio aria-hidden className="size-3.5 text-admin-success" /> Visitors right now
                  </p>
                  <p className="tabular mt-1 font-admin-display text-2xl font-bold">{count(live.visitorsNow)}</p>
                  <p className="text-[11px] text-admin-ink-faint">Active in the last 5 minutes</p>
                </div>
                <Stat label="Sales today" value={inr(live.todaySalesPaise)} />
                <Stat label="Sessions today" value={count(live.todaySessions)} />
                <Stat label="Orders today" value={count(live.todayOrders)} />
              </div>
              <h3 className="mt-5 text-[13px] font-semibold text-admin-ink">Customer behaviour, last 10 minutes</h3>
              <div className="mt-2">
                <BarList
                  items={[
                    { key: "carts", label: "Active carts", value: live.activeCarts, display: count(live.activeCarts) },
                    { key: "checkout", label: "Checking out", value: live.checkingOut, display: count(live.checkingOut) },
                    { key: "purchased", label: "Purchased", value: live.purchased, display: count(live.purchased) },
                  ]}
                />
              </div>
            </div>
            <div>
              <h3 className="text-[13px] font-semibold text-admin-ink">Visitors by location, last 30 minutes</h3>
              <div className="mt-2">
                <BarList items={countItems(live.locations, "")} empty="Nobody on the site right now." />
              </div>
            </div>
          </CardContent>
        </Card>
      </Section>

      {/* ---------------------------------------------------------------- Overview charts */}
      <Section id="sales" title="Sales" description={`${range.from} to ${range.to}, by ${bucket === "day" ? "day" : "week (from Monday)"}.`}>
        <div className="grid gap-5 lg:grid-cols-2">
          <ReportCard title="Total sales" description={`${inr(k.salesPaise)} in this range.`}>
            <LineChart
              ariaLabel="Total sales over time"
              labels={labels}
              format={inr}
              series={[
                { name: "This period", values: o.trend.map((p) => p.salesPaise) },
                { name: prevName, values: prevValues((p) => p.salesPaise), compare: true },
              ]}
            />
          </ReportCard>
          <ReportCard title="Sales breakdown" description="Order totals split into their parts. Our prices include GST, so tax is part of gross sales.">
            <dl className="grid gap-1.5 text-[13px]">
              {(
                [
                  ["Gross sales", b.grossPaise, false],
                  ["Discounts", -b.discountPaise, false],
                  ["Returns (refunds made)", -b.returnsPaise, false],
                  ["Net sales", b.netPaise, true],
                  ["Shipping charges", b.shippingPaise, false],
                  ["Cash on delivery fees", b.codFeePaise, false],
                  ["Total sales", b.totalPaise, true],
                  ["GST included above", b.taxPaise, false],
                ] as const
              ).map(([label, value, strong]) => (
                <div key={label} className={cn("flex justify-between gap-3 border-b border-admin-border py-1.5 last:border-0", strong && "font-semibold")}>
                  <dt>{label}</dt>
                  <dd className="tabular">{inr(value)}</dd>
                </div>
              ))}
            </dl>
          </ReportCard>
          <ReportCard title="Sales by channel" description="How customers paid.">
            <BarList items={moneyItems(o.salesByChannel)} showShare />
          </ReportCard>
          <ReportCard title="Top products by units sold">
            <BarList
              items={o.topProductsByUnits.map((p) => ({
                key: p.key,
                label: p.name,
                value: p.units,
                display: `${count(p.units)} units · ${inr(p.revenuePaise)}`,
              }))}
            />
          </ReportCard>
          <ReportCard title="Sales by state" description="From the shipping address.">
            <BarList items={moneyItems(o.ordersByState.slice(0, 12))} showShare />
          </ReportCard>
          <ReportCard title="Sales by city">
            <BarList items={moneyItems(o.ordersByCity.slice(0, 12))} showShare />
          </ReportCard>
          <ReportCard title="Sales by discount code" className="lg:col-span-2">
            <BarList items={moneyItems(o.salesByCoupon)} showShare />
          </ReportCard>
        </div>
      </Section>

      <Section id="orders" title="Orders">
        <div className="grid gap-5 lg:grid-cols-2">
          <ReportCard title="Total orders" description={`${count(k.orders)} orders in this range.`}>
            <LineChart
              ariaLabel="Orders over time"
              labels={labels}
              format={(v) => count(Math.round(v))}
              series={[
                { name: "This period", values: o.trend.map((p) => p.orders) },
                { name: prevName, values: prevValues((p) => p.orders), compare: true },
              ]}
            />
          </ReportCard>
          <ReportCard title="Average order value" description="Total sales divided by orders.">
            <LineChart
              ariaLabel="Average order value over time"
              labels={labels}
              format={inr}
              series={[
                { name: "This period", values: o.trend.map((p) => p.aovPaise) },
                { name: prevName, values: prevValues((p) => p.aovPaise), compare: true },
              ]}
            />
          </ReportCard>
        </div>
        <ReportCard title="Fulfilment" description="Orders placed in this range (pending and expired checkouts left out).">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Orders placed" value={count(f.placed)} />
            <Stat label="Fulfilled (shipped or later)" value={count(f.fulfilled)} />
            <Stat label="Unfulfilled" value={count(f.unfulfilled)} />
            <Stat label="Delivered" value={count(f.delivered)} />
            <Stat label="Cancelled" value={count(f.cancelled)} />
            <Stat label="Return rate" value={formatPercent(f.returnRate)} hint={`${count(f.returned)} returned or RTO`} />
            <Stat label="Average time to ship" value={formatHours(f.avgHoursToShip)} hint="Placed to shipped" />
            <Stat label="Average delivery time" value={formatHours(f.avgHoursToDeliver)} hint="Shipped to delivered" />
          </div>
        </ReportCard>
      </Section>

      <Section id="acquisition" title="Acquisition" description="Visits to the online store. Location is approximate, from the visitor's network.">
        <div className="grid gap-5 lg:grid-cols-2">
          <ReportCard title="Online store sessions" description={`${count(k.sessions)} sessions in this range.`}>
            <LineChart
              ariaLabel="Sessions over time"
              labels={labels}
              format={(v) => count(Math.round(v))}
              series={[
                { name: "This period", values: o.trend.map((p) => p.sessions) },
                { name: prevName, values: prevValues((p) => p.sessions), compare: true },
              ]}
            />
          </ReportCard>
          <ReportCard title="Visits">
            <div className="grid grid-cols-2 gap-3">
              <Stat label="Sessions" value={count(acq.sessions)} />
              <Stat label="Page views" value={count(acq.pageviews)} />
              <Stat label="Bounce rate" value={formatPercent(acq.bounceRate)} hint="Sessions that saw one page" />
              <Stat label="Average session" value={formatSeconds(acq.avgSessionSeconds)} />
              <Stat label="Pages per session" value={acq.pagesPerSession === null ? "-" : acq.pagesPerSession.toFixed(2)} />
            </div>
          </ReportCard>
          <ReportCard title="Sessions by traffic source">
            <BarList items={countItems(o.sessionsBySource)} showShare />
          </ReportCard>
          <ReportCard title="Sessions by social source">
            <BarList items={countItems(o.sessionsBySocial)} showShare empty="No visits from social sites in this range." />
          </ReportCard>
          <ReportCard title="Sessions by device type">
            <BarList items={countItems(o.sessionsByDevice)} showShare />
          </ReportCard>
          <ReportCard title="Top landing pages" description="The first page of each visit.">
            <BarList
              items={o.topLandingPages.map((r) => ({
                key: r.label,
                label: <span className="font-mono text-xs">{r.label}</span>,
                value: r.value,
                display: `${count(r.value)} sessions`,
              }))}
            />
          </ReportCard>
          <ReportCard title="Sessions by country">
            <BarList items={countItems(o.sessionsByCountry)} showShare />
          </ReportCard>
          <ReportCard title="Sessions by region">
            <BarList items={countItems(o.sessionsByRegion)} showShare />
          </ReportCard>
          <ReportCard title="Sessions by city" className="lg:col-span-2">
            <BarList items={countItems(o.sessionsByCity)} showShare />
          </ReportCard>
        </div>
      </Section>

      <Section id="behaviour" title="Behaviour">
        <div className="grid gap-5 lg:grid-cols-2">
          <ReportCard
            title="Online store conversion"
            description="Visits that reached each step, counted once per visit. Orders we could not tie to a visit are real sales but are not in the funnel."
          >
            <BarList
              items={o.funnel.map((s) => ({
                key: s.key,
                label: s.label,
                value: s.count,
                display: `${count(s.count)}${s.ofPrevious !== null ? ` · ${formatPercent(s.ofPrevious)} of previous` : ""}`,
              }))}
            />
            <div className="mt-4 grid grid-cols-2 gap-3">
              <Stat label="Add-to-cart rate" value={formatPercent(sessionsTotal > 0 ? step("cart") / sessionsTotal : null)} />
              <Stat label="Reached checkout" value={formatPercent(sessionsTotal > 0 ? step("checkout") / sessionsTotal : null)} />
              <Stat
                label="Checkout completion"
                value={formatPercent(step("checkout") > 0 ? step("purchase") / step("checkout") : null)}
              />
              <Stat label="Conversion rate" value={formatPercent(sessionsTotal > 0 ? step("purchase") / sessionsTotal : null, 2)} />
            </div>
          </ReportCard>
          <ReportCard title="Conversion rate over time" description="Share of sessions with a purchase.">
            <LineChart
              ariaLabel="Conversion rate over time"
              labels={labels}
              format={(v) => formatPercent(v, 2)}
              series={[
                { name: "This period", values: o.trend.map((p) => p.conversionRate) },
                { name: prevName, values: prevValues((p) => p.conversionRate), compare: true },
              ]}
            />
          </ReportCard>
          <ReportCard title="Top online store searches">
            <SimpleTable
              caption="Top searches"
              rows={o.searches}
              rowKey={(r) => r.term}
              empty="No searches in this range."
              columns={[
                { header: "Search term", cell: (r) => r.term },
                { header: "Searches", numeric: true, cell: (r) => count(r.searches) },
                { header: "No results", numeric: true, cell: (r) => count(r.noResults) },
              ]}
            />
          </ReportCard>
          <ReportCard title="Searches with no results">
            <BarList
              items={o.searches
                .filter((s) => s.noResults > 0)
                .sort((x, y) => y.noResults - x.noResults)
                .map((s) => ({ key: s.term, label: s.term, value: s.noResults, display: `${count(s.noResults)}` }))}
              empty="Every search found something."
            />
          </ReportCard>
        </div>
      </Section>

      <Section id="customers" title="Customers" description="A customer is an account, or an e-mail address for guest orders.">
        <div className="grid gap-5 lg:grid-cols-2">
          <ReportCard title="Returning customer rate" description="Orders from first-time buyers and from repeat buyers.">
            <StackedBarChart
              ariaLabel="First-time and returning orders over time"
              keys={["First-time", "Returning"]}
              data={o.trend.map((p) => ({ label: p.bucket, values: [p.firstTimeOrders, p.returningOrders] }))}
            />
          </ReportCard>
          <ReportCard title="Customer summary">
            <div className="grid grid-cols-2 gap-3">
              <Stat label="Customers who ordered" value={count(c.customers)} />
              <Stat label="New" value={count(c.newCustomers)} hint="First order in this range" />
              <Stat label="Returning" value={count(c.returningCustomers)} />
              <Stat label="Repeat purchase rate" value={formatPercent(c.repeatPurchaseRate)} hint="Two or more orders, ever" />
              <Stat label="Average lifetime value" value={c.avgLifetimePaise === null ? "-" : inr(c.avgLifetimePaise)} />
              <Stat label="Orders per customer" value={c.avgOrdersPerCustomer === null ? "-" : c.avgOrdersPerCustomer.toFixed(2)} />
              <Stat label="Days between orders" value={c.avgDaysBetweenOrders === null ? "-" : `${c.avgDaysBetweenOrders}`} hint="Repeat customers, average" />
            </div>
          </ReportCard>
        </div>
      </Section>

      <Section id="finances" title="Finances">
        <div className="grid gap-5 lg:grid-cols-2">
          <ReportCard title="Finance summary">
            <div className="grid grid-cols-2 gap-3">
              <Stat label="Gross sales" value={inr(b.grossPaise)} />
              <Stat label="Net sales" value={inr(b.netPaise)} />
              <Stat label="Refunds made" value={inr(b.returnsPaise)} />
              <Stat label="Discounts" value={inr(b.discountPaise)} />
              <Stat label="GST collected (included)" value={inr(b.taxPaise)} />
              <Stat label="Shipping and COD fees" value={inr(b.shippingPaise + b.codFeePaise)} />
              <Stat label="Total sales" value={inr(b.totalPaise)} />
              <Stat label="COD pending collection" value={inr(o.codPendingPaise)} />
            </div>
          </ReportCard>
          <ReportCard title="Payments by method">
            <BarList items={moneyItems(o.salesByChannel)} showShare />
          </ReportCard>
        </div>
      </Section>

      <Section id="inventory" title="Inventory" description="Active products. Sell-through is units sold in the range against sold plus on hand.">
        <ReportCard title="Stock and sell-through" description="Top 20 by units sold. The Excel download has every variant.">
          <SimpleTable
            caption="Stock and sell-through"
            rows={o.inventory.slice(0, 20)}
            rowKey={(r) => r.sku}
            empty="No active products."
            columns={[
              { header: "Product", cell: (r) => r.name },
              { header: "SKU", cell: (r) => <span className="font-mono text-xs">{r.sku}</span> },
              { header: "On hand", numeric: true, cell: (r) => count(r.onHand) },
              { header: "Sold", numeric: true, cell: (r) => count(r.sold) },
              { header: "Sell-through", numeric: true, cell: (r) => formatPercent(r.sellThrough) },
              { header: "Per day", numeric: true, cell: (r) => r.perDay.toFixed(2) },
              { header: "Days left", numeric: true, cell: (r) => (r.daysLeft === null ? "-" : count(r.daysLeft)) },
            ]}
          />
        </ReportCard>
      </Section>

      <Section id="marketing" title="Marketing" description="From the visit that placed the order: the site that sent it and any campaign (UTM) tags on the link.">
        <div className="grid gap-5 lg:grid-cols-2">
          <ReportCard title="Sales attributed to traffic source">
            <BarList items={moneyItems(o.salesBySource)} showShare empty="No sales tied to a visit in this range." />
          </ReportCard>
          <ReportCard title="Campaigns" description="Links tagged with utm_source / utm_campaign.">
            <SimpleTable
              caption="Campaigns"
              rows={o.marketing}
              rowKey={(r) => `${r.campaign}|${r.source}`}
              empty="No tagged campaign visits in this range."
              columns={[
                { header: "Campaign", cell: (r) => r.campaign },
                { header: "Source", cell: (r) => r.source },
                { header: "Sessions", numeric: true, cell: (r) => count(r.sessions) },
                { header: "Orders", numeric: true, cell: (r) => count(r.orders) },
                { header: "Sales", numeric: true, cell: (r) => inr(r.salesPaise) },
              ]}
            />
          </ReportCard>
        </div>
      </Section>

      {/* ---------------------------------------------------------------- Operations */}
      <div id="activity" className="mt-8 grid scroll-mt-20 gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Recent orders</CardTitle>
            <Link href="/admin/orders" className="rounded-md text-[13px] font-medium text-admin-primary hover:underline">
              View all
            </Link>
          </CardHeader>
          <CardContent>
            {stats.recentOrders.length === 0 ? (
              <p className="py-6 text-center text-[13px] text-admin-ink-muted">No orders yet.</p>
            ) : (
              <ul className="-mx-2 flex flex-col gap-0.5">
                {stats.recentOrders.map((r) => (
                  <li key={r.id}>
                    <Link
                      href={`/admin/orders/${r.id}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-transparent px-3 py-2.5 transition-[transform,background-color,border-color,box-shadow] duration-200 hover:-translate-y-px hover:border-admin-border hover:bg-admin-surface hover:shadow-md"
                    >
                      <span className="min-w-0">
                        <span className="block font-mono text-[13px] font-medium text-admin-ink">{r.ref}</span>
                        <span className="block text-xs text-admin-ink-muted">
                          {r.customerName || "Guest"} · {formatDateTime(r.placedAt)}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <OrderStatusBadge status={r.status} />
                        <PaymentStatusBadge status={r.paymentStatus} />
                        <FulfilmentBadge status={r.fulfillmentStatus} />
                        <span className="tabular w-24 text-right text-[13px] font-semibold">{formatINR(r.totalPaise)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="grid content-start gap-5">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                Payment anomalies
                {anomalyCount > 0 ? <span aria-hidden className="admin-live-dot text-admin-danger" /> : null}
                <Badge tone={anomalyCount > 0 ? "danger" : "success"}>{anomalyCount > 0 ? anomalyCount : "All clear"}</Badge>
              </CardTitle>
              <CardDescription>
                Refunds that did not complete, duplicate charges and late payments.
                {a.lateConfirmed7d > 0 ? ` ${a.lateConfirmed7d} late payment(s) were still confirmed this week.` : ""}
              </CardDescription>
            </CardHeader>
            {a.items.length > 0 ? (
              <CardContent>
                <ul className="-mx-2 flex flex-col gap-0.5 text-[13px]">
                  {a.items.map((i, idx) => (
                    <li key={`${i.orderId}-${idx}`}>
                      <Link href={`/admin/orders/${i.orderId}`} className="flex items-start justify-between gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-admin-danger-soft">
                        <span>
                          <span className="block text-admin-ink">{ANOMALY_LABEL[i.kind]}</span>
                          <span className="block font-mono text-xs text-admin-ink-muted">{i.ref}</span>
                        </span>
                        <span className="tabular shrink-0">{formatINR(i.amountPaise)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </CardContent>
            ) : null}
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Catalogue</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
              <Link href="/admin/products?status=active" className="rounded-md transition-colors hover:text-admin-primary hover:underline">
                <span className="tabular font-semibold">{stats.products.active}</span> active
              </Link>
              <Link href="/admin/products?status=draft" className="rounded-md transition-colors hover:text-admin-primary hover:underline">
                <span className="tabular font-semibold">{stats.products.draft}</span> drafts
              </Link>
              <span>
                <span className="tabular font-semibold">{stats.products.archived}</span> archived
              </span>
            </CardContent>
          </Card>
        </div>
      </div>

      {stats.recentActivity.length > 0 ? (
        <Card className="mt-5">
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-admin-border text-[13px]">
              {stats.recentActivity.map((x) => (
                <li key={x.id} className="flex items-center justify-between gap-3 py-2.5">
                  <span>
                    <span className="font-medium">{x.actorName ?? "System"}</span> <span className="text-admin-ink-muted">{x.action}</span>
                  </span>
                  <time className="shrink-0 text-xs text-admin-ink-faint" dateTime={x.createdAt.toISOString()}>
                    {formatDateTime(x.createdAt)}
                  </time>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
