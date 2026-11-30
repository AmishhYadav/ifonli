import type { OrderListFilters } from "@/server/services/admin/orders";
import {
  FULFILLMENT_STATUSES,
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  type FulfillmentStatus,
  type OrderStatus,
  type PaymentStatus,
} from "@/server/domain/order-state";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const pick = <T extends string>(allowed: readonly T[], v: string | undefined): T | undefined =>
  v && (allowed as readonly string[]).includes(v) ? (v as T) : undefined;
const date = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

/** Order list filters from URL params (the list page and its Excel export share them). */
export function parseOrderFilters(sp: Record<string, string | string[] | undefined>): OrderListFilters {
  return {
    status: pick<OrderStatus>(ORDER_STATUSES, one(sp.status)),
    paymentStatus: pick<PaymentStatus>(PAYMENT_STATUSES, one(sp.payment)),
    fulfillmentStatus: pick<FulfillmentStatus>(FULFILLMENT_STATUSES, one(sp.fulfilment)),
    method: pick(["razorpay", "cod"] as const, one(sp.method)),
    from: date(one(sp.from)),
    to: date(one(sp.to)),
    q: one(sp.q)?.slice(0, 100) || undefined,
  };
}
