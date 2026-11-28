import "server-only";

import {
  consumeRateLimit,
  digestKey,
  releaseRateLimit,
  type RateLimitRule,
} from "../rate-limit";
import type { DbClient } from "../queries/shared";

/**
 * Per-contact order budgets. Checkout is also limited per IP and per cart (short windows), but both
 * are cheap to rotate, and a cash-on-delivery order takes stock immediately (prepaid orders reserve
 * it), so someone could empty the shop with junk orders. A fake order still has to carry an e-mail
 * and a phone, so each normalised e-mail and each normalised phone gets its own daily budget: at
 * most `ORDERS_PER_DAY` new orders (any payment method) and at most `COD_ORDERS_PER_DAY` of them
 * cash on delivery.
 *
 * Contacts are cheaper to rotate than they look (any mailbox hands out endless `+tag` and, at
 * gmail, dotted aliases; phones cost a SIM), so the e-mail KEY is the canonical mailbox
 * (`canonicalEmailForBudget`: tag stripped, gmail dots ignored) while the stored e-mail is never
 * altered. Because a free e-mail address can still be minted in bulk, COD orders also count against
 * a per-IP daily budget (`COD_ORDERS_PER_IP_PER_DAY`), so stock cannot be hoarded by rotating
 * contacts from one connection. The IP budget is skipped when the IP is unknown (everyone would
 * otherwise share one bucket).
 *
 * Keys are digests (never the raw e-mail, number or IP). The window is a fixed 24 h one (UTC days,
 * so it resets at 05:30 IST), like every other `rate_limits` budget.
 */

export const ORDERS_PER_DAY = 5;
export const COD_ORDERS_PER_DAY = 3;
/** Higher than the per-contact COD budget: a campus, hostel or office shares one public IP. */
export const COD_ORDERS_PER_IP_PER_DAY = 5;
const WINDOW_SECONDS = 24 * 60 * 60;

const ALL_RULE: RateLimitRule = { limit: ORDERS_PER_DAY, windowSeconds: WINDOW_SECONDS };
const COD_RULE: RateLimitRule = { limit: COD_ORDERS_PER_DAY, windowSeconds: WINDOW_SECONDS };
const COD_IP_RULE: RateLimitRule = { limit: COD_ORDERS_PER_IP_PER_DAY, windowSeconds: WINDOW_SECONDS };

/** What the customer sees when a budget is used up (calm: it may be a genuine repeat customer). */
export const CONTACT_LIMIT_MESSAGE =
  "We've received several orders with these details today. Please try again tomorrow or contact us.";

export interface ContactBudget {
  key: string;
  rule: RateLimitRule;
}

/**
 * The mailbox an address really delivers to, for budget KEYS only (never store this): trimmed,
 * lower-cased, the `+tag` dropped (any domain), and for gmail.com / googlemail.com the dots in the
 * local part ignored and the domain mapped to gmail.com. Anything that does not look like
 * `local@domain` is returned trimmed and lower-cased.
 */
export function canonicalEmailForBudget(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at <= 0 || at === e.length - 1) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus > 0) local = local.slice(0, plus);
  if (domain === "gmail.com" || domain === "googlemail.com") {
    domain = "gmail.com";
    local = local.replace(/\./g, "");
  }
  return `${local}@${domain}`;
}

/** What the budgets need to know about an order. `ip` is the visitor's address, when known. */
export interface ContactBudgetInput {
  email: string;
  phone: string;
  paymentMethod: "razorpay" | "cod";
  ip?: string | null;
}

/**
 * The budgets one new order counts against, in a FIXED order (sorted by key). The order matters:
 * the counters are row-locked until the order transaction ends, so two checkouts that share a
 * contact must always take the rows in the same sequence or they could deadlock.
 *
 * `email` is canonicalised here for the key (see `canonicalEmailForBudget`) and `phone` must be
 * `+91XXXXXXXXXX`.
 */
export function contactBudgets(contact: ContactBudgetInput): ContactBudget[] {
  const who = [
    { kind: "email", digest: digestKey(canonicalEmailForBudget(contact.email)) },
    { kind: "phone", digest: digestKey(contact.phone) },
  ];
  const budgets: ContactBudget[] = [];
  for (const { kind, digest } of who) {
    budgets.push({ key: `order:${kind}:${digest}`, rule: ALL_RULE });
    if (contact.paymentMethod === "cod") {
      budgets.push({ key: `order-cod:${kind}:${digest}`, rule: COD_RULE });
    }
  }
  const ip = contact.ip?.trim();
  if (contact.paymentMethod === "cod" && ip && ip !== "unknown") {
    budgets.push({ key: `order-cod:ip:${digestKey(ip.toLowerCase())}`, rule: COD_IP_RULE });
  }
  return budgets.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * True when the budgets are switched off: ONLY for the functional e2e run (`next dev` with the
 * mock checkout, which places many orders with one test contact). A production build can never
 * relax them, whatever the other variable says.
 */
export function contactLimitsRelaxed(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV !== "production" && env.E2E_MOCK_CHECKOUT === "1";
}

export type ContactLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Counts one new order against the contact's budgets. Call it INSIDE the order transaction with the
 * transaction handle, after the idempotency replay check and before the insert:
 *  - a refusal (or any later failure that rolls the transaction back: stock, coupon, ...) leaves the
 *    counters untouched, so only orders that are really created use up budget;
 *  - the counters are upserted atomically, so parallel submits cannot slip past the limit.
 */
export async function consumeContactOrderBudget(
  tx: DbClient,
  contact: ContactBudgetInput,
  now: Date,
): Promise<ContactLimitDecision> {
  let retryAfterSeconds = 0;
  let allowed = true;
  for (const { key, rule } of contactBudgets(contact)) {
    const decision = await consumeRateLimit(tx, key, rule, now);
    if (!decision.allowed) {
      allowed = false;
      retryAfterSeconds = Math.max(retryAfterSeconds, decision.retryAfterSeconds);
    }
  }
  return allowed ? { allowed: true } : { allowed: false, retryAfterSeconds };
}

/**
 * Gives the budget back for an order that was created but never took anything: its payment could
 * not be started (the provider was down), so the order was expired at once. Without this, a payment
 * outage would burn a genuine customer's day of orders. Pass the same `now` the order was created at.
 */
export async function releaseContactOrderBudget(
  db: DbClient,
  contact: ContactBudgetInput,
  now: Date,
): Promise<void> {
  for (const { key, rule } of contactBudgets(contact)) {
    await releaseRateLimit(db, key, rule, now);
  }
}
