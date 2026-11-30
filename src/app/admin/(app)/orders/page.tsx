import type { Metadata } from "next";
import { Download } from "lucide-react";
import Link from "next/link";

import { StatCard } from "@/components/admin/dashboard/StatCard";
import { OrdersTable } from "@/components/admin/orders/OrdersTable";
import { Button, PageHeader, cn } from "@/components/admin/ui";
import { formatINR } from "@/lib/money";
import { requireAdmin } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { istDateString } from "@/server/domain/ist";
import { getOrdersSummary } from "@/server/services/admin/exports";
import { listAdminOrders } from "@/server/services/admin/orders";
import { addDays } from "@/server/services/analytics/dates";

import { parseOrderFilters } from "./filters";

/** Session-gated and dynamic: exempt from instant-navigation validation (see admin/layout.tsx). */
export const instant = false;

export const metadata: Metadata = { title: "Orders" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdmin("order:view");
  const sp = await searchParams;
  const filters = parseOrderFilters(sp);
  const page = Math.max(1, Number.parseInt(one(sp.page) ?? "1", 10) || 1);
  const db = getDb();
  const [list, summary] = await Promise.all([listAdminOrders(db, { ...filters, page }), getOrdersSummary(db, filters)]);

  const urlFilters = {
    status: filters.status ?? "",
    payment: filters.paymentStatus ?? "",
    fulfilment: filters.fulfillmentStatus ?? "",
    method: filters.method ?? "",
    from: filters.from ?? "",
    to: filters.to ?? "",
    q: filters.q ?? "",
  };
  const query = (over: Record<string, string>) =>
    new URLSearchParams(Object.entries({ ...urlFilters, ...over }).filter(([, v]) => v !== "")).toString();
  const today = istDateString(new Date());
  const presets = [
    { label: "Today", from: today, to: today },
    { label: "Yesterday", from: addDays(today, -1), to: addDays(today, -1) },
    { label: "Last 7 days", from: addDays(today, -6), to: today },
    { label: "Last 30 days", from: addDays(today, -29), to: today },
    { label: "Last 90 days", from: addDays(today, -89), to: today },
    { label: "All time", from: "", to: "" },
  ];
  const rangeText =
    filters.from || filters.to ? `${filters.from ?? "the first order"} to ${filters.to ?? "today"}` : "all dates";

  return (
    <>
      <PageHeader
        title="Orders"
        description="Every order, newest first. Click one to fulfil, refund or print."
        actions={
          <Button asChild variant="outline">
            <a href={`/admin/orders/export?${query({})}`} download>
              <Download aria-hidden />
              Download Excel
            </a>
          </Button>
        }
      />

      <nav aria-label="Date range" className="mb-3 flex flex-wrap items-center gap-1.5 text-[13px]">
        <span className="mr-1 text-admin-ink-muted">Date:</span>
        {presets.map((p) => {
          const active = (filters.from ?? "") === p.from && (filters.to ?? "") === p.to;
          return (
            <Link
              key={p.label}
              href={`/admin/orders?${query({ from: p.from, to: p.to })}`}
              aria-current={active ? "true" : undefined}
              className={cn(
                "rounded-full border px-3 py-1 transition-colors",
                active
                  ? "border-admin-primary bg-admin-primary-soft font-medium text-admin-primary"
                  : "border-admin-border text-admin-ink-muted hover:border-admin-primary hover:text-admin-primary",
              )}
            >
              {p.label}
            </Link>
          );
        })}
        <span className="text-admin-ink-faint">or pick dates in the filters below (India time)</span>
      </nav>

      <section aria-label={`Totals for ${rangeText}`} className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Orders" value={summary.orders.toLocaleString("en-IN")} hint={`Matching the filters, ${rangeText}`} />
        <StatCard
          label="Total sales done"
          value={summary.sales.toLocaleString("en-IN")}
          hint="Paid online or COD placed, not cancelled or refunded"
        />
        <StatCard
          label="Revenue generated"
          value={formatINR(Math.round(summary.revenuePaise))}
          hint={summary.refundedPaise > 0 ? `${formatINR(Math.round(summary.refundedPaise))} refunded on these orders` : "Order totals of those sales"}
        />
        <StatCard label="Average order value" value={summary.aovPaise === null ? "-" : formatINR(summary.aovPaise)} />
      </section>

      <OrdersTable
        rows={list.items.map((o) => ({ ...o, placedAt: o.placedAt.toISOString() }))}
        total={list.total}
        page={list.page}
        pageCount={list.pageCount}
        pageSize={list.pageSize}
        filters={urlFilters}
      />
    </>
  );
}
