import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { db } from "~/db";
import {
  items,
  itemTags,
  notificationDeliveries,
  schedules,
  scheduleHistory,
} from "~/db/schema";
import { dateInZone } from "~/utils/time-zone";
import { getNextOccurrence } from "./recurrence";

// Kept in its own module so `server.ts` can reach it via a dynamic import
// from inside the `fireSchedule` handler. tanstack-start strips handler
// bodies (and their imports) from the client bundle; a top-level re-export
// from `server.ts` would keep this code — and therefore `db` / `postgres` —
// in the browser build.

/**
 * Fire a due schedule: clone the task, write history, queue the notification
 * and advance the schedule, all in one transaction. Returns `fired: false` if
 * the schedule is not due or another caller is firing it.
 *
 * Callable without a Start server-function request context. Used by both the
 * `fireSchedule` server fn (HTTP path) and the background scheduler.
 */
export async function fireScheduleImpl(
  scheduleId: string,
  userId: string,
): Promise<{ fired: boolean; createdItemId: string | null }> {
  console.info(`Firing schedule ${scheduleId}...`);

  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(schedules)
      .innerJoin(items, eq(items.id, schedules.itemId))
      .where(
        and(
          eq(schedules.id, scheduleId),
          eq(items.userId, userId),
          inArray(schedules.status, ["active", "snoozed"]),
        ),
      )
      .for("update", { of: schedules, skipLocked: true });

    if (!current) return { fired: false, createdItemId: null };

    const schedule = current.schedules;
    const item = current.items;
    const firedAt = new Date();
    const now = firedAt.toISOString();

    const dueAt =
      schedule.status === "snoozed"
        ? schedule.snoozedUntil
        : schedule.reminderTime;
    if (!dueAt || Date.parse(dueAt) > firedAt.getTime()) {
      return { fired: false, createdItemId: null };
    }

    let createdItemId: string | null = null;

    if (schedule.cloneOnFire) {
      createdItemId = `tsk_${crypto.randomUUID()}`;
      const todayStr = dateInZone(firedAt, schedule.timeZone ?? "UTC");

      const [maxRow] = await tx
        .select({ max: sql<string | null>`MAX(${items.sortOrder})` })
        .from(items)
        .where(
          and(
            eq(items.userId, userId),
            eq(items.type, "task"),
            isNull(items.parentItemId),
            isNull(items.dateCompleted),
            eq(items.date, todayStr),
          ),
        );

      await tx.insert(items).values({
        id: createdItemId,
        type: "task",
        title: item.title,
        content: item.content,
        date: todayStr,
        dateCompleted: null,
        parentItemId: null,
        sortOrder: generateKeyBetween(maxRow?.max ?? null, null),
        userId,
        dateCreated: now,
        dateUpdated: now,
      });

      const parentTags = await tx
        .select({ tagId: itemTags.tagId })
        .from(itemTags)
        .where(eq(itemTags.itemId, item.id));

      if (parentTags.length > 0) {
        await tx
          .insert(itemTags)
          .values(
            parentTags.map((t) => ({ itemId: createdItemId!, tagId: t.tagId })),
          );
      }

      await tx.insert(scheduleHistory).values({
        id: `shx_${crypto.randomUUID()}`,
        scheduleId,
        firedAt: now,
        action: "task_created",
        createdItemId,
      });
    }

    const pending = {
      title: item.title,
      attempts: 0,
      nextAttemptAt: now,
      sentAt: null,
      failedAt: null,
      lastError: null,
      dateCreated: now,
    };
    // The lock rules out a double fire, so a conflict means the user set the
    // reminder back to a time that already fired. Notify again.
    await tx
      .insert(notificationDeliveries)
      .values({
        ...pending,
        id: `ntf_${crypto.randomUUID()}`,
        scheduleId,
        userId,
        occurrence: new Date(dueAt).toISOString(),
      })
      .onConflictDoUpdate({
        target: [
          notificationDeliveries.scheduleId,
          notificationDeliveries.occurrence,
        ],
        set: pending,
      });

    // A snooze can end before a series' `reminderTime`; that time is still to
    // come.
    const nextDate = !schedule.rrule
      ? null
      : Date.parse(schedule.reminderTime) > firedAt.getTime()
        ? new Date(schedule.reminderTime)
        : getNextOccurrence(
            schedule.rrule,
            {
              anchorTime: schedule.anchorTime ?? schedule.reminderTime,
              timeZone: schedule.timeZone,
            },
            firedAt,
          );

    await tx
      .update(schedules)
      .set(
        nextDate
          ? {
              reminderTime: nextDate.toISOString(),
              snoozedUntil: null,
              status: "active",
              dateUpdated: now,
            }
          : { status: "completed", dateUpdated: now },
      )
      .where(eq(schedules.id, scheduleId));

    return { fired: true, createdItemId };
  });
}
