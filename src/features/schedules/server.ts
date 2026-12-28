import { createServerFn } from "@tanstack/react-start";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import z from "zod";
import { db } from "~/db";
import {
  items,
  pushSubscriptions,
  schedules,
  scheduleHistory,
} from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { checkContentLength, insertItem } from "~/features/items/server";
import { getRequestTimeZone } from "~/utils/request-time-zone";
import { dateInZone, instantInZone } from "~/utils/time-zone";
import {
  TEXT_MAX,
  NOTE_CONTENT_MAX,
  idString,
  isoDate,
  isoDatetime,
  tagIdList,
  titleString,
} from "~/utils/validation";
import { SNOOZE_DURATIONS, type SnoozeDuration } from "./consts";
import { getNextOccurrence, reanchor } from "./recurrence";
import type { Schedule, ScheduleWithItem } from "./types";
import { pushEndpoint, rruleString } from "./validation";

// ─── Helpers ─────────────────────────────────────────────────────────

function toSchedule(r: typeof schedules.$inferSelect): Schedule {
  return {
    id: r.id,
    itemId: r.itemId,
    reminderTime: r.reminderTime,
    rrule: r.rrule,
    snoozedUntil: r.snoozedUntil,
    cloneOnFire: r.cloneOnFire,
    status: r.status as Schedule["status"],
    dateCreated: r.dateCreated,
    dateUpdated: r.dateUpdated,
  };
}

function computeSnoozedUntil(
  duration: SnoozeDuration,
  timeZone: string,
): string {
  if (duration === "tomorrow9am") {
    const today = dateInZone(new Date(), timeZone);
    return instantInZone(today, timeZone, { days: 1, hour: 9 }).toISOString();
  }
  const ms = SNOOZE_DURATIONS[duration] as number;
  return new Date(Date.now() + ms).toISOString();
}

const effectiveFireTime = sql`COALESCE(${schedules.snoozedUntil}, ${schedules.reminderTime})`;

// ─── Fetch ───────────────────────────────────────────────────────────

export const fetchSchedules = createServerFn({ method: "GET" }).handler(
  async () => {
    const results = await db
      .select({
        schedule: schedules,
        itemTitle: items.title,
        itemContent: items.content,
        itemType: items.type,
      })
      .from(schedules)
      .innerJoin(items, eq(items.id, schedules.itemId))
      .where(
        and(
          eq(items.userId, DEFAULT_USER_ID),
          inArray(schedules.status, ["active", "snoozed"]),
        ),
      )
      .orderBy(asc(effectiveFireTime), asc(schedules.id));

    return results.map(
      (r): ScheduleWithItem => ({
        ...toSchedule(r.schedule),
        itemTitle: r.itemTitle,
        itemContent: r.itemContent,
        itemType: r.itemType,
      }),
    );
  },
);

export const fetchSchedulesForItem = createServerFn({ method: "GET" })
  .inputValidator(
    z.object({
      itemId: idString,
    }),
  )
  .handler(async ({ data }) => {
    // Only surface schedules that still affect the user (active or snoozed).
    // Dismissed/completed rows stay in the DB for history but shouldn't drive
    // the inline reminders list — that would diverge from the bell indicator,
    // which is computed from the active+snoozed list via `fetchSchedules`.
    // Order by the effective fire time (snoozedUntil takes precedence) so
    // a snoozed schedule shows up where it will actually fire next.
    const results = await db
      .select()
      .from(schedules)
      .innerJoin(items, eq(items.id, schedules.itemId))
      .where(
        and(
          eq(schedules.itemId, data.itemId),
          eq(items.userId, DEFAULT_USER_ID),
          inArray(schedules.status, ["active", "snoozed"]),
        ),
      )
      .orderBy(asc(effectiveFireTime), asc(schedules.id));

    return results.map((r) => toSchedule(r.schedules));
  });

// ─── Create ──────────────────────────────────────────────────────────

export const createSchedule = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      itemId: idString,
      reminderTime: isoDatetime,
      rrule: rruleString.optional(),
      cloneOnFire: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const id = `sch_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    console.info(`Creating schedule ${id} for item ${data.itemId}...`);

    // Verify the item belongs to the user
    const [owned] = await db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.id, data.itemId), eq(items.userId, DEFAULT_USER_ID)));

    if (!owned) throw new Error("Item not found");

    const [result] = await db
      .insert(schedules)
      .values({
        id,
        itemId: data.itemId,
        reminderTime: data.reminderTime,
        anchorTime: data.reminderTime,
        timeZone: getRequestTimeZone(),
        rrule: data.rrule ?? null,
        snoozedUntil: null,
        cloneOnFire: data.cloneOnFire ?? false,
        status: "active",
        dateCreated: now,
        dateUpdated: now,
      })
      .returning();

    return toSchedule(result);
  });

// ─── Update ──────────────────────────────────────────────────────────

export const updateSchedule = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      id: idString,
      reminderTime: isoDatetime.optional(),
      // Checked in the handler, and only when it changes.
      rrule: z.string().max(1000).or(z.null()).optional(),
      cloneOnFire: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Updating schedule ${data.id}...`);
    const { id, ...updates } = data;

    // Verify the schedule belongs to the user
    const [current] = await db
      .select({
        reminderTime: schedules.reminderTime,
        anchorTime: schedules.anchorTime,
        rrule: schedules.rrule,
        timeZone: schedules.timeZone,
      })
      .from(schedules)
      .innerJoin(items, eq(items.id, schedules.itemId))
      .where(and(eq(schedules.id, id), eq(items.userId, DEFAULT_USER_ID)));

    if (!current) return null;

    const timeChanged = updates.reminderTime !== undefined;
    const ruleChanged =
      updates.rrule !== undefined && updates.rrule !== current.rrule;
    if (ruleChanged) rruleString.nullable().parse(updates.rrule);

    // A new time restarts the series in the browser's zone. A new rule keeps
    // the series' time of day, so it also keeps the schedule's zone.
    const series = timeChanged
      ? {
          anchorTime: updates.reminderTime,
          timeZone: getRequestTimeZone() ?? current.timeZone,
        }
      : ruleChanged && {
          anchorTime: reanchor(
            updates.rrule ?? current.rrule!,
            {
              anchorTime: current.anchorTime ?? current.reminderTime,
              timeZone: current.timeZone,
            },
            current.reminderTime,
          ),
          timeZone: current.timeZone ?? getRequestTimeZone(),
        };

    const [result] = await db
      .update(schedules)
      .set({
        ...updates,
        ...(timeChanged && { status: "active", snoozedUntil: null }),
        ...series,
        dateUpdated: new Date().toISOString(),
      })
      .where(eq(schedules.id, id))
      .returning();

    return result ? toSchedule(result) : null;
  });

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
  .inputValidator(
    z.object({
      itemId: idString,
      title: titleString.optional(),
      // Limits depend on the item type, so the handler checks them.
      content: z.string().or(z.null()).optional(),
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Updating reminder item ${data.itemId}...`);
    const { itemId, ...updates } = data;
    const owned = and(eq(items.id, itemId), eq(items.userId, DEFAULT_USER_ID));

    const [item] = await db
      .select({ type: items.type })
      .from(items)
      .where(owned);

    if (!item) throw new Error("Item not found");

    if (item.type === "note") {
      if (updates.content === null || updates.content === "") {
        throw new Error("Note content cannot be empty");
      }
    }
    await checkContentLength(
      itemId,
      DEFAULT_USER_ID,
      updates.content,
      item.type === "note" ? NOTE_CONTENT_MAX : TEXT_MAX,
    );

    const [result] = await db
      .update(items)
      .set({ ...updates, dateUpdated: new Date().toISOString() })
      .where(owned)
      .returning({ id: items.id });

    if (!result) throw new Error("Item not found");

    return result;
  });

// ─── Delete ──────────────────────────────────────────────────────────

export const deleteSchedule = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      scheduleId: idString,
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Deleting schedule ${data.scheduleId}...`);

    // Verify the schedule belongs to the user
    const [owned] = await db
      .select({ id: schedules.id })
      .from(schedules)
      .innerJoin(items, eq(items.id, schedules.itemId))
      .where(
        and(
          eq(schedules.id, data.scheduleId),
          eq(items.userId, DEFAULT_USER_ID),
        ),
      );

    if (!owned) return;

    await db.delete(schedules).where(eq(schedules.id, data.scheduleId));
  });

// ─── Snooze ──────────────────────────────────────────────────────────

export const snoozeSchedule = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      scheduleId: idString,
      duration: z.enum(["5m", "15m", "1h", "tomorrow9am"]),
    }),
  )
  .handler(async ({ data }) => {
    const snoozedUntil = computeSnoozedUntil(
      data.duration,
      getRequestTimeZone() ?? "UTC",
    );
    const now = new Date().toISOString();
    console.info(
      `Snoozing schedule ${data.scheduleId} until ${snoozedUntil}...`,
    );

    // Verify the schedule belongs to the user
    const [owned] = await db
      .select({ id: schedules.id })
      .from(schedules)
      .innerJoin(items, eq(items.id, schedules.itemId))
      .where(
        and(
          eq(schedules.id, data.scheduleId),
          eq(items.userId, DEFAULT_USER_ID),
        ),
      );

    if (!owned) return null;

    const [result] = await db
      .update(schedules)
      .set({
        snoozedUntil,
        status: "snoozed",
        dateUpdated: now,
      })
      .where(eq(schedules.id, data.scheduleId))
      .returning();

    // Snoozes are not logged to history — the snooze state is already visible
    // on the active reminder row, and historical snooze entries add noise
    // without telling you anything useful after the reminder fires again.

    return result ? toSchedule(result) : null;
  });

// ─── Dismiss ─────────────────────────────────────────────────────────

export const dismissSchedule = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      scheduleId: idString,
    }),
  )
  .handler(async ({ data }) => {
    const now = new Date().toISOString();
    console.info(`Dismissing schedule ${data.scheduleId}...`);

    // Verify the schedule belongs to the user
    const [current] = await db
      .select({ schedule: schedules })
      .from(schedules)
      .innerJoin(items, eq(items.id, schedules.itemId))
      .where(
        and(
          eq(schedules.id, data.scheduleId),
          eq(items.userId, DEFAULT_USER_ID),
        ),
      );

    if (!current) return null;

    const userOwnsSchedule = sql`EXISTS (SELECT 1 FROM ${items} WHERE ${items.id} = ${schedules.itemId} AND ${items.userId} = ${DEFAULT_USER_ID})`;

    // Recurring: advance to next occurrence
    if (current.schedule.rrule) {
      const afterDate = new Date(
        Math.max(Date.parse(current.schedule.reminderTime), Date.now()),
      );
      const nextDate = getNextOccurrence(
        current.schedule.rrule,
        {
          anchorTime:
            current.schedule.anchorTime ?? current.schedule.reminderTime,
          timeZone: current.schedule.timeZone,
        },
        afterDate,
      );
      if (nextDate) {
        const result = await db.transaction(async (tx) => {
          const [updated] = await tx
            .update(schedules)
            .set({
              reminderTime: nextDate.toISOString(),
              snoozedUntil: null,
              status: "active",
              dateUpdated: now,
            })
            .where(and(eq(schedules.id, data.scheduleId), userOwnsSchedule))
            .returning();

          if (updated) {
            await tx.insert(scheduleHistory).values({
              id: `shx_${crypto.randomUUID()}`,
              scheduleId: data.scheduleId,
              firedAt: now,
              action: "dismissed",
              createdItemId: null,
            });
          }

          return updated;
        });

        return result ? toSchedule(result) : null;
      }
    }

    // One-off: mark as dismissed
    const result = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(schedules)
        .set({
          status: "dismissed",
          snoozedUntil: null,
          dateUpdated: now,
        })
        .where(and(eq(schedules.id, data.scheduleId), userOwnsSchedule))
        .returning();

      if (updated) {
        await tx.insert(scheduleHistory).values({
          id: `shx_${crypto.randomUUID()}`,
          scheduleId: data.scheduleId,
          firedAt: now,
          action: "dismissed",
          createdItemId: null,
        });
      }

      return updated;
    });

    return result ? toSchedule(result) : null;
  });

// ─── Convenience: Create Event + Schedule ────────────────────────────

export const createEventWithSchedule = createServerFn({ method: "POST" })
  .inputValidator(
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
  .handler(async ({ data }) => {
    const scheduleId = `sch_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    console.info(`Creating event+schedule "${data.title}" (${scheduleId})...`);

    const result = await db.transaction(async (tx) => {
      const eventResult = await insertItem(tx, {
        userId: DEFAULT_USER_ID,
        type: "event",
        title: data.title,
        content: data.content,
        date: data.date,
        tagIds: data.tagIds,
      });

      // Create schedule
      const [scheduleResult] = await tx
        .insert(schedules)
        .values({
          id: scheduleId,
          itemId: eventResult.id,
          reminderTime: data.reminderTime,
          anchorTime: data.reminderTime,
          timeZone: getRequestTimeZone(),
          rrule: data.rrule ?? null,
          snoozedUntil: null,
          cloneOnFire: data.cloneOnFire ?? false,
          status: "active",
          dateCreated: now,
          dateUpdated: now,
        })
        .returning();

      return { event: eventResult, schedule: toSchedule(scheduleResult) };
    });

    return result;
  });

// ─── Push Subscriptions ──────────────────────────────────────────────

export const subscribePush = createServerFn({ method: "POST" })
  .inputValidator(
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
  .inputValidator(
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
