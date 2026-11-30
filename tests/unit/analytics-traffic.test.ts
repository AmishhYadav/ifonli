import { describe, expect, it } from "vitest";

import { deviceClass, landingMeta, referrerHost } from "@/lib/analytics/visit-meta";
import { eventBatchSchema, toEventRows } from "@/server/services/analytics/schema";
import { classifyTraffic } from "@/server/services/analytics/traffic";

const c = (ref: string | null, utmSource: string | null = null, utmMedium: string | null = null) =>
  classifyTraffic({ ref, utmSource, utmMedium });

describe("classifyTraffic", () => {
  it("sorts referrers and UTM tags into sources", () => {
    expect(c(null)).toEqual({ source: "Direct", detail: null });
    expect(c("google.co.in")).toEqual({ source: "Search", detail: "Google" });
    expect(c("www.bing.com").source).toBe("Search");
    expect(c("l.instagram.com")).toEqual({ source: "Social", detail: "Instagram" });
    expect(c("lm.facebook.com")).toEqual({ source: "Social", detail: "Facebook" });
    expect(c("t.co")).toEqual({ source: "Social", detail: "X (Twitter)" });
    expect(c("mail.google.com").source).toBe("Email");
    expect(c("someblog.in")).toEqual({ source: "Referral", detail: "someblog.in" });
    expect(c(null, "newsletter", "email").source).toBe("Email");
    expect(c(null, "instagram", "cpc")).toEqual({ source: "Paid", detail: "Instagram" });
    expect(c(null, "ig", "social").source).toBe("Social");
    expect(c(null, "whatsapp")).toEqual({ source: "Social", detail: "WhatsApp" });
    expect(c(null, "partner-site").source).toBe("Referral");
  });

  it("does not mistake look-alike hosts", () => {
    expect(c("notgoogle.example").source).toBe("Referral");
    expect(c("fbsomething.com").source).toBe("Referral");
  });
});

describe("visit meta", () => {
  it("classifies devices", () => {
    expect(deviceClass("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148", 390, true)).toBe("Mobile");
    expect(deviceClass("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari", 412, true)).toBe("Mobile");
    expect(deviceClass("Mozilla/5.0 (Linux; Android 13; SM-X200) Safari", 800, true)).toBe("Tablet");
    expect(deviceClass("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", 820, true)).toBe("Tablet");
    expect(deviceClass("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120", 1080, false)).toBe("Desktop");
  });

  it("keeps only another site's host as the referrer", () => {
    expect(referrerHost("https://www.google.com/search?q=charms", "ifonli.com")).toBe("google.com");
    expect(referrerHost("https://ifonli.com/products/x", "ifonli.com")).toBeUndefined();
    expect(referrerHost("", "ifonli.com")).toBeUndefined();
    expect(referrerHost("not a url", "ifonli.com")).toBeUndefined();
  });

  it("builds landing meta that passes the ingest schema", () => {
    const meta = landingMeta({
      search: "?utm_source=Instagram&utm_medium=cpc&utm_campaign=Diwali%20Drop",
      referrer: "https://l.instagram.com/",
      host: "ifonli.com",
      device: "Mobile",
    });
    expect(meta).toEqual({ dev: "Mobile", ref: "l.instagram.com", utm_s: "instagram", utm_m: "cpc", utm_c: "diwali drop" });
    const batch = eventBatchSchema.safeParse({ sessionId: "abcdefghijklmnop", events: [{ event: "page_view", path: "/", meta }] });
    expect(batch.success).toBe(true);
  });

  it("adds the edge location to page views only", () => {
    const parsed = eventBatchSchema.parse({
      sessionId: "abcdefghijklmnop",
      events: [
        { event: "page_view", path: "/", meta: { dev: "Desktop" } },
        { event: "view_cart", path: "/cart" },
      ],
    });
    const rows = toEventRows(parsed, new Date(), { cc: "IN", rg: "MH", city: "Mumbai" });
    expect(rows[0]!.meta).toEqual({ dev: "Desktop", cc: "IN", rg: "MH", city: "Mumbai" });
    expect(rows[1]!.meta).toBeNull();
    expect(toEventRows(parsed, new Date())[0]!.meta).toEqual({ dev: "Desktop" });
  });
});
