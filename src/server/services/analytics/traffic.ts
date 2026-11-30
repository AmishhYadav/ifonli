/**
 * Traffic source classification for landing page views (pure). A visit's source comes from its first
 * page view: the referring site's host (`meta.ref`) and any UTM tags (`meta.utm_s` / `utm_m`).
 */

export type TrafficSource = "Direct" | "Search" | "Social" | "Email" | "Paid" | "Referral";

export const TRAFFIC_SOURCES: readonly TrafficSource[] = ["Direct", "Search", "Social", "Email", "Paid", "Referral"];

const SEARCH = [
  ["google.", "Google"],
  ["bing.", "Bing"],
  ["duckduckgo.", "DuckDuckGo"],
  ["yahoo.", "Yahoo"],
  ["ecosia.", "Ecosia"],
  ["yandex.", "Yandex"],
  ["baidu.", "Baidu"],
  ["search.brave.", "Brave"],
  ["chatgpt.", "ChatGPT"],
  ["perplexity.", "Perplexity"],
] as const;

const SOCIAL = [
  ["instagram", "Instagram"],
  ["facebook", "Facebook"],
  ["fb", "Facebook"],
  ["t.co", "X (Twitter)"],
  ["twitter", "X (Twitter)"],
  ["x.com", "X (Twitter)"],
  ["linkedin", "LinkedIn"],
  ["lnkd.in", "LinkedIn"],
  ["pinterest", "Pinterest"],
  ["pin.it", "Pinterest"],
  ["reddit", "Reddit"],
  ["youtube", "YouTube"],
  ["youtu.be", "YouTube"],
  ["whatsapp", "WhatsApp"],
  ["wa.me", "WhatsApp"],
  ["snapchat", "Snapchat"],
  ["tiktok", "TikTok"],
  ["threads", "Threads"],
  ["telegram", "Telegram"],
  ["t.me", "Telegram"],
] as const;

const MAIL_HOSTS = ["mail.google.", "outlook.", "mail.yahoo.", "mail.", "webmail."];
const PAID_MEDIUMS = new Set(["cpc", "ppc", "paid", "paidsocial", "paid_social", "paid-social", "display", "cpm", "ads", "ad"]);

function match(value: string, table: readonly (readonly [string, string])[]): string | null {
  const v = value.toLowerCase();
  const tokens = v.split(/[.\s_-]/);
  for (const [needle, name] of table) {
    // "google." / "t.co": a host fragment; "instagram": a whole word of the host or UTM source.
    if (needle.includes(".") ? v === needle || v.startsWith(needle) || v.includes(`.${needle}`) : tokens.includes(needle)) {
      return name;
    }
  }
  return null;
}

export interface LandingSource {
  ref: string | null;
  utmSource: string | null;
  utmMedium: string | null;
}

/** Broad source of a visit, plus the named network for social and search visits. */
export function classifyTraffic(l: LandingSource): { source: TrafficSource; detail: string | null } {
  const ref = (l.ref ?? "").toLowerCase().trim();
  const us = (l.utmSource ?? "").toLowerCase().trim();
  const um = (l.utmMedium ?? "").toLowerCase().trim();

  if (um === "email" || um === "e-mail" || um === "newsletter") return { source: "Email", detail: l.utmSource || null };
  if (PAID_MEDIUMS.has(um)) return { source: "Paid", detail: match(us, SOCIAL) ?? match(us, SEARCH) ?? (l.utmSource || null) };

  if (us) {
    const social = match(us, SOCIAL);
    if (social || um === "social") return { source: "Social", detail: social ?? l.utmSource };
    const search = match(us, SEARCH);
    if (search) return { source: "Search", detail: search };
    if (us.includes("mail") || us.includes("newsletter")) return { source: "Email", detail: l.utmSource };
  }

  if (ref) {
    if (MAIL_HOSTS.some((h) => ref.startsWith(h))) return { source: "Email", detail: ref };
    const social = match(ref, SOCIAL);
    if (social) return { source: "Social", detail: social };
    const search = match(ref, SEARCH);
    if (search) return { source: "Search", detail: search };
    return { source: "Referral", detail: ref };
  }

  if (us) return { source: "Referral", detail: l.utmSource };
  return { source: "Direct", detail: null };
}
