import { describe, expect, it, vi } from "vitest";

// A Razorpay SDK whose calls never answer: the provider must give up with a typed, retryable error.
const rq = { defaults: {} as { timeout?: number } };
vi.mock("razorpay", () => {
  class FakeRazorpay {
    api = { rq };
    orders = {
      create: () => new Promise(() => {}),
      fetchPayments: () => Promise.resolve({ items: [] }),
    };
    payments = {
      fetch: () => new Promise(() => {}),
      refund: () => new Promise(() => {}),
      fetchMultipleRefund: () => Promise.resolve({ items: [] }),
      capture: () => new Promise(() => {}),
    };
  }
  return { default: FakeRazorpay };
});

import { PaymentProviderError } from "@/server/payments/provider";
import { RAZORPAY_TIMEOUT_MS, createRazorpayProvider } from "@/server/payments/razorpay";

describe("createRazorpayProvider timeouts", () => {
  it("sets the SDK's axios timeout and defaults it to 10 s", () => {
    createRazorpayProvider({ keyId: "rzp_test_x", keySecret: "s" });
    expect(RAZORPAY_TIMEOUT_MS).toBe(10_000);
    expect(rq.defaults.timeout).toBe(RAZORPAY_TIMEOUT_MS);
  });

  it("rejects a stalled create order with a retryable PaymentProviderError", async () => {
    const provider = createRazorpayProvider({ keyId: "rzp_test_x", keySecret: "s", timeoutMs: 20 });
    const err = await provider.createOrder({ amountPaise: 1000, receipt: "IFO-1", notes: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(PaymentProviderError);
    expect(err.retryable).toBe(true);
    expect(err.message).toMatch(/create order/);
  });

  it("rejects a stalled refund the same way, so the caller can retry and adopt it by receipt", async () => {
    const provider = createRazorpayProvider({ keyId: "rzp_test_x", keySecret: "s", timeoutMs: 20 });
    const err = await provider.refund("pay_1", { amountPaise: 500, receipt: "r1", notes: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(PaymentProviderError);
    expect(err.retryable).toBe(true);
  });

  it("still passes quick answers through", async () => {
    const provider = createRazorpayProvider({ keyId: "rzp_test_x", keySecret: "s", timeoutMs: 20 });
    expect(await provider.listRefunds("pay_1")).toEqual([]);
  });
});
