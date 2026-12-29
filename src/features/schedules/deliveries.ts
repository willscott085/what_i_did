import { and, asc, eq, gte, isNull, lt, lte, or, sql } from "drizzle-orm";
import { db } from "~/db";
import { redactDbError } from "~/db/errors";
import { notificationDeliveries } from "~/db/schema";
import { sendPushNotification } from "./push";

const MAX_ATTEMPTS = 5;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FIRST_RETRY_MS = 60_000; // must exceed the push timeout, see below
const BATCH_SIZE = 50;

type Delivery = typeof notificationDeliveries.$inferSelect;

const pending = and(
  isNull(notificationDeliveries.sentAt),
  isNull(notificationDeliveries.failedAt),
);

/**
 * Send queued notifications that are due an attempt. Failures are retried
 * after 1, 4, 16 and 64 minutes, then the row is kept with its error.
 *
 * Delivery is at-least-once: a crash after the push service accepts a message
 * but before `sent_at` is saved sends it again.
 */
export async function sendPendingDeliveries(): Promise<void> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - MAX_AGE_MS).toISOString();
  const attemptDue = lte(
    notificationDeliveries.nextAttemptAt,
    now.toISOString(),
  );

  // Rows still pending after the last attempt come from a crash during it.
  await db
    .update(notificationDeliveries)
    .set({
      failedAt: now.toISOString(),
      lastError: sql`COALESCE(${notificationDeliveries.lastError}, 'Gave up before the notification was sent')`,
    })
    .where(
      and(
        pending,
        attemptDue,
        or(
          gte(notificationDeliveries.attempts, MAX_ATTEMPTS),
          lt(notificationDeliveries.dateCreated, cutoff),
        ),
      ),
    );

  const due = await db
    .select()
    .from(notificationDeliveries)
    .where(and(pending, attemptDue))
    .orderBy(asc(notificationDeliveries.nextAttemptAt))
    .limit(BATCH_SIZE);

  // In parallel, so stalled endpoints cost one timeout, not one each.
  let failed = 0;
  await Promise.all(
    due.map((delivery) =>
      deliver(delivery).catch((err) => {
        failed++;
        console.error(
          `[scheduler] Failed on delivery ${delivery.id}:`,
          redactDbError(err),
        );
      }),
    ),
  );
  if (failed) throw new Error(`${failed} of ${due.length} delivery(s) failed`);
}

async function deliver(delivery: Delivery): Promise<void> {
  const attempts = delivery.attempts + 1;

  // Claim by scheduling the next attempt first: no other process sends this
  // row meanwhile, and a crash here is retried.
  const thisAttempt = and(
    eq(notificationDeliveries.id, delivery.id),
    eq(notificationDeliveries.attempts, attempts),
    pending,
  );
  const [claimed] = await db
    .update(notificationDeliveries)
    .set({
      attempts,
      nextAttemptAt: new Date(
        Date.now() + FIRST_RETRY_MS * 4 ** (attempts - 1),
      ).toISOString(),
    })
    .where(
      and(
        eq(notificationDeliveries.id, delivery.id),
        eq(notificationDeliveries.attempts, delivery.attempts),
        eq(notificationDeliveries.nextAttemptAt, delivery.nextAttemptAt),
        pending,
      ),
    )
    .returning({ id: notificationDeliveries.id });
  if (!claimed) return;

  const result = await sendPushNotification(delivery.userId, {
    title: "Reminder",
    body: delivery.title,
    url: "/reminders",
    tag: `reminder-${delivery.scheduleId}`,
  });
  const now = new Date().toISOString();

  if (result.ok) {
    await db
      .update(notificationDeliveries)
      .set({ sentAt: now, lastError: null })
      .where(thisAttempt);
    return;
  }

  const giveUp = !result.retry || attempts >= MAX_ATTEMPTS;
  console.warn(
    `[scheduler] Delivery ${delivery.id} attempt ${attempts} failed: ${result.error}${giveUp ? " (giving up)" : ""}`,
  );
  await db
    .update(notificationDeliveries)
    .set({ lastError: result.error, failedAt: giveUp ? now : null })
    .where(thisAttempt);
}
