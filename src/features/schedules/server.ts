import { createServerFn } from "@tanstack/react-start";
import { and, eq, inArray, isNull } from "drizzle-orm";
import z from "zod";
import { db } from "~/db";
import { items, pushSubscriptions, schedules } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { getRequestTimeZone } from "~/utils/request-time-zone";
import {
  TEXT_MAX,
  idString,
  isoDate,
  isoDatetime,
  tagIdList,
  titleString,
} from "~/utils/validation";
import { pushEndpoint, rruleString } from "./validation";
import * as operations from "./operations";

// ─── Fetch ───────────────────────────────────────────────────────────

export const fetchSchedules = createServerFn({ method: "GET" }).handler(() =>
  operations.fetchSchedules(db),
);

export const fetchSchedulesForItem = createServerFn({ method: "GET" })
  .validator(
    z.object({
      itemId: idString,
    }),
  )
  .handler(({ data }) => operations.fetchSchedulesForItem(db, data));

// ─── Create ──────────────────────────────────────────────────────────

export const createSchedule = createServerFn({ method: "POST" })
  .validator(
    z.object({
      itemId: idString,
      reminderTime: isoDatetime,
      rrule: rruleString.optional(),
      cloneOnFire: z.boolean().optional(),
    }),
  )
  .handler(({ data }) =>
    operations.createSchedule(db, data, getRequestTimeZone()),
  );

// ─── Update ──────────────────────────────────────────────────────────

export const updateSchedule = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: idString,
      reminderTime: isoDatetime.optional(),
      // Checked in the operation, and only when it changes.
      rrule: z.string().max(1000).or(z.null()).optional(),
      cloneOnFire: z.boolean().optional(),
    }),
  )
  .handler(({ data }) =>
    operations.updateSchedule(db, data, getRequestTimeZone()),
  );

/** Give schedules created before time zones were stored the browser's zone. */
export const fillScheduleTimeZones = createServerFn({ method: "POST" }).handler(
  async () => {
    const timeZone = getRequestTimeZone();
    if (!timeZone) return;

    await db
      .update(schedules)
      .set({ timeZone })
      .where(
        and(
          isNull(schedules.timeZone),
          inArray(
            schedules.itemId,
            db
              .select({ id: items.id })
              .from(items)
              .where(eq(items.userId, DEFAULT_USER_ID)),
          ),
        ),
      );
  },
);

export const updateReminderItem = createServerFn({ method: "POST" })
  .validator(
    z.object({
      itemId: idString,
      title: titleString.optional(),
      // Limits depend on the item type, so the operation checks them.
      content: z.string().or(z.null()).optional(),
    }),
  )
  .handler(({ data }) => operations.updateReminderItem(db, data));

// ─── Delete ──────────────────────────────────────────────────────────

export const deleteSchedule = createServerFn({ method: "POST" })
  .validator(
    z.object({
      scheduleId: idString,
    }),
  )
  .handler(({ data }) => operations.deleteSchedule(db, data));

// ─── Snooze ──────────────────────────────────────────────────────────

export const snoozeSchedule = createServerFn({ method: "POST" })
  .validator(
    z.object({
      scheduleId: idString,
      duration: z.enum(["5m", "15m", "1h", "tomorrow9am"]),
    }),
  )
  .handler(({ data }) =>
    operations.snoozeSchedule(db, data, getRequestTimeZone() ?? "UTC"),
  );

// ─── Dismiss ─────────────────────────────────────────────────────────

export const dismissSchedule = createServerFn({ method: "POST" })
  .validator(
    z.object({
      scheduleId: idString,
    }),
  )
  .handler(({ data }) => operations.dismissSchedule(db, data));

// ─── Convenience: Create Event + Schedule ────────────────────────────

export const createEventWithSchedule = createServerFn({ method: "POST" })
  .validator(
    z.object({
      title: titleString,
      content: z.string().max(TEXT_MAX).optional(),
      date: isoDate.optional(),
      tagIds: tagIdList.optional(),
      reminderTime: isoDatetime,
      rrule: rruleString.optional(),
      cloneOnFire: z.boolean().optional(),
    }),
  )
  .handler(({ data }) =>
    operations.createEventWithSchedule(db, data, getRequestTimeZone()),
  );

// ─── Push Subscriptions ──────────────────────────────────────────────

export const subscribePush = createServerFn({ method: "POST" })
  .validator(
    z.object({
      endpoint: pushEndpoint,
      p256dh: z.string().min(1).max(255),
      auth: z.string().min(1).max(255),
    }),
  )
  .handler(async ({ data }) => {
    const now = new Date().toISOString();
    const id = `psb_${crypto.randomUUID()}`;

    // Atomic upsert on the `endpoint` unique index — avoids a select→insert
    // race that would otherwise let two concurrent subscribePush calls create
    // duplicate rows (and `sendPushNotification` double-deliver).
    const [row] = await db
      .insert(pushSubscriptions)
      .values({
        id,
        userId: DEFAULT_USER_ID,
        endpoint: data.endpoint,
        p256dh: data.p256dh,
        auth: data.auth,
        dateCreated: now,
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: {
          userId: DEFAULT_USER_ID,
          p256dh: data.p256dh,
          auth: data.auth,
        },
      })
      .returning({ id: pushSubscriptions.id });

    return { id: row.id };
  });

export const unsubscribePush = createServerFn({ method: "POST" })
  .validator(
    z.object({
      endpoint: z.string().min(1).max(4096),
    }),
  )
  .handler(async ({ data }) => {
    await db
      .delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.endpoint, data.endpoint),
          eq(pushSubscriptions.userId, DEFAULT_USER_ID),
        ),
      );
  });
