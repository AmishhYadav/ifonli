import "server-only";

import { and, eq, isNotNull, isNull, lt, or } from "drizzle-orm";

import { notificationOutbox, session, verification, webhookEvents } from "@/server/db/schema";
import { deleteExpiredCarts } from "@/server/services/cart";
import type { DbClient } from "@/server/services/queries/shared";
import { pruneRateLimits } from "@/server/services/rate-limit";
import {
  purgeClosedContactMessages,
  purgeClosedSupportCases,
  sweepOrphanSupportPhotos,
  type PhotoSweepStorage,
} from "@/server/services/retention";

/** Webhook events are kept this long for support lookups (processed) or debugging (failed / never processed), then deleted. */
export const WEBHOOK_RETENTION_DAYS = 90;

/** E-mails that were delivered are kept this long (to answer "did you send it?"), then deleted: they hold addresses and names. */
export const SENT_NOTIFICATION_RETENTION_DAYS = 90;

/** E-mails that were given up on (`failed`) are kept this long for debugging, then deleted: they hold addresses and names. */
export const FAILED_NOTIFICATION_RETENTION_DAYS = 90;

export interface CleanupResult {
  cartsDeleted: number;
  webhookEventsDeleted: number;
  rateLimitWindowsDeleted: number;
  sentNotificationsDeleted: number;
  failedNotificationsDeleted: number;
  expiredSessionsDeleted: number;
  expiredVerificationsDeleted: number;
  /** Closed contact messages past their retention period (see `services/retention.ts`). */
  contactMessagesDeleted: number;
  /** Closed support cases whose description and photos were erased. */
  supportCasesErased: number;
  /** Support photos in Storage that no case references. */
  orphanPhotosDeleted: number;
}

/**
 * The daily cleanup. Personal-data retention (contact messages, support cases, orphan photos) lives in
 * `services/retention.ts`; orders and invoices are never purged here (tax records, ~8 years).
 * `deps` lets tests replace Storage.
 */
export async function cleanupHousekeeping(
  db: DbClient,
  now: Date = new Date(),
  deps: { photoStorage?: PhotoSweepStorage; removePhotos?: (paths: string[]) => Promise<void> } = {},
): Promise<CleanupResult> {
  const cartsDeleted = await deleteExpiredCarts(db, now);
  const webhooks = await db
    .delete(webhookEvents)
    .where(
      or(
        and(
          isNotNull(webhookEvents.processedAt),
          lt(webhookEvents.processedAt, new Date(now.getTime() - WEBHOOK_RETENTION_DAYS * 86_400_000)),
        ),
        // Failed or never processed: the reconcile cron has long given up on these.
        and(
          isNull(webhookEvents.processedAt),
          lt(webhookEvents.createdAt, new Date(now.getTime() - WEBHOOK_RETENTION_DAYS * 86_400_000)),
        ),
      ),
    )
    .returning({ id: webhookEvents.id });
  const rateLimitWindowsDeleted = await pruneRateLimits(db, new Date(now.getTime() - 86_400_000));
  const notifications = await db
    .delete(notificationOutbox)
    .where(
      and(
        eq(notificationOutbox.status, "sent"),
        lt(notificationOutbox.sentAt, new Date(now.getTime() - SENT_NOTIFICATION_RETENTION_DAYS * 86_400_000)),
      ),
    )
    .returning({ id: notificationOutbox.id });
  const failedNotifications = await db
    .delete(notificationOutbox)
    .where(
      and(
        eq(notificationOutbox.status, "failed"),
        lt(notificationOutbox.createdAt, new Date(now.getTime() - FAILED_NOTIFICATION_RETENTION_DAYS * 86_400_000)),
      ),
    )
    .returning({ id: notificationOutbox.id });
  // Better Auth never sweeps these itself: signed-out and abandoned sessions, and used-up sign-in codes.
  const sessions = await db.delete(session).where(lt(session.expiresAt, now)).returning({ id: session.id });
  const verifications = await db
    .delete(verification)
    .where(lt(verification.expiresAt, now))
    .returning({ id: verification.id });
  const contactMessagesDeleted = await purgeClosedContactMessages(db, now);
  const supportCasesErased = await purgeClosedSupportCases(db, now, { removePhotos: deps.removePhotos });
  const orphanPhotosDeleted = await sweepOrphanSupportPhotos(db, now, deps.photoStorage);
  return {
    cartsDeleted,
    webhookEventsDeleted: webhooks.length,
    rateLimitWindowsDeleted,
    sentNotificationsDeleted: notifications.length,
    failedNotificationsDeleted: failedNotifications.length,
    expiredSessionsDeleted: sessions.length,
    expiredVerificationsDeleted: verifications.length,
    contactMessagesDeleted,
    supportCasesErased,
    orphanPhotosDeleted,
  };
}
