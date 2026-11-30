/**
 * Visit context sent with `page_view` (browser side, pure helpers): the device class on every page view,
 * and on the first page view of a tab also the referring site's host and the UTM tags of the landing URL.
 * No full referrer URL (it can carry personal data in its query), only the host.
 */
import type { EventMeta } from "./events";

export type DeviceClass = "Mobile" | "Tablet" | "Desktop";

/** Coarse device class from a user agent, the screen's short side (CSS px) and touch support. */
export function deviceClass(userAgent: string, shortSide: number | null, touch: boolean): DeviceClass {
  const ua = userAgent.toLowerCase();
  if (/ipad|tablet|playbook|silk|kindle/.test(ua) || (/android/.test(ua) && !/mobile/.test(ua))) return "Tablet";
  // iPadOS reports a desktop Safari user agent: a touch screen with a large short side is a tablet.
  if (/macintosh/.test(ua) && touch && (shortSide ?? 0) >= 600) return "Tablet";
  if (/mobi|iphone|ipod|android|blackberry|opera mini|iemobile/.test(ua)) return "Mobile";
  if (touch && shortSide !== null && shortSide < 600) return "Mobile";
  return "Desktop";
}

const clean = (v: string | null | undefined, max = 60): string | undefined => {
  const t = (v ?? "").trim().toLowerCase().slice(0, max);
  return t ? t : undefined;
};

/** Referrer host when it is another site ("" or our own host gives undefined). */
export function referrerHost(referrer: string, ownHost: string): string | undefined {
  if (!referrer) return undefined;
  try {
    const host = new URL(referrer).hostname.replace(/^www\./, "");
    return host && host !== ownHost.replace(/^www\./, "") ? clean(host) : undefined;
  } catch {
    return undefined;
  }
}

/** Meta for one landing page view. */
export function landingMeta(input: {
  search: string;
  referrer: string;
  host: string;
  device: DeviceClass;
}): EventMeta {
  const q = new URLSearchParams(input.search);
  const meta: EventMeta = { dev: input.device };
  const ref = referrerHost(input.referrer, input.host);
  const us = clean(q.get("utm_source"));
  const um = clean(q.get("utm_medium"));
  const uc = clean(q.get("utm_campaign"), 80);
  if (ref) meta.ref = ref;
  if (us) meta.utm_s = us;
  if (um) meta.utm_m = um;
  if (uc) meta.utm_c = uc;
  return meta;
}

/** Current browser's device class (safe to call only in the browser). */
export function currentDevice(): DeviceClass {
  const short = typeof screen !== "undefined" ? Math.min(screen.width, screen.height) : null;
  const touch = typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 0;
  return deviceClass(typeof navigator !== "undefined" ? navigator.userAgent : "", short, touch);
}
