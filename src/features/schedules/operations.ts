import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { items, schedules, scheduleHistory } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import {
  checkContentLength,
  insertItem,
  type Executor,
  contentColumn,
  applyWindow,
  type ListWindow,
} from "~/features/items/server";
import { dateInZone, instantInZone } from "~/utils/time-zone";
import { TEXT_MAX, NOTE_CONTENT_MAX } from "~/utils/validation";
import { SNOOZE_DURATIONS, type SnoozeDuration } from "./consts";
import { getNextOccurrence, reanchor } from "./recurrence";
import type { Schedule, ScheduleWithItem } from "./types";
import { rruleString } from "./validation";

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

export async function fetchSchedules(
  executor: Executor,
  options: ListWindow & {
    /** Cut the item's content to this many characters. */
    contentMax?: number;
  } = {},
) {
  const query = executor
    .select({
      schedule: schedules,
      itemTitle: items.title,
      itemContent: contentColumn(options.contentMax),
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
    .orderBy(asc(effectiveFireTime), asc(schedules.id))
    .$dynamic();
  const results = await applyWindow(query, options);

  return results.map((r): ScheduleWithItem => ({
    ...toSchedule(r.schedule),
    itemTitle: r.itemTitle,
    itemContent: r.itemContent,
    itemType: r.itemType,
  }));
}

export async function fetchSchedulesForItem(
  executor: Executor,
  data: { itemId: string },
) {
  // Only surface schedules that still affect the user (active or snoozed).
  // Dismissed/completed rows stay in the DB for history but shouldn't drive
  // the inline reminders list — that would diverge from the bell indicator,
  // which is computed from the active+snoozed list via `fetchSchedules`.
  // Order by the effective fire time (snoozedUntil takes precedence) so
  // a snoozed schedule shows up where it will actually fire next.
  const results = await executor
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
}

export async function createSchedule(
  executor: Executor,
  data: {
    itemId: string;
    reminderTime: string;
    rrule?: string;
    cloneOnFire?: boolean;
  },
  timeZone: string | null,
) {
  const id = `sch_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  console.info(`Creating schedule ${id} for item ${data.itemId}...`);

  // Verify the item belongs to the user
  const [owned] = await executor
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.id, data.itemId), eq(items.userId, DEFAULT_USER_ID)));

  if (!owned) throw new Error("Item not found");

  const [result] = await executor
    .insert(schedules)
    .values({
      id,
      itemId: data.itemId,
      reminderTime: data.reminderTime,
      anchorTime: data.reminderTime,
      timeZone: timeZone,
      rrule: data.rrule ?? null,
      snoozedUntil: null,
      cloneOnFire: data.cloneOnFire ?? false,
      status: "active",
      dateCreated: now,
      dateUpdated: now,
    })
    .returning();

  return toSchedule(result);
}

export async function updateSchedule(
  executor: Executor,
  data: {
    id: string;
    reminderTime?: string;
    rrule?: string | null;
    cloneOnFire?: boolean;
  },
  timeZone: string | null,
) {
  console.info(`Updating schedule ${data.id}...`);
  const { id, ...updates } = data;

  // Verify the schedule belongs to the user
  const [current] = await executor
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
        timeZone: timeZone ?? current.timeZone,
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
        timeZone: current.timeZone ?? timeZone,
      };

  const [result] = await executor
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
}

export async function updateReminderItem(
  executor: Executor,
  data: {
    itemId: string;
    title?: string;
    content?: string | null;
  },
) {
  console.info(`Updating reminder item ${data.itemId}...`);
  const { itemId, ...updates } = data;
  const owned = and(eq(items.id, itemId), eq(items.userId, DEFAULT_USER_ID));

  const [item] = await executor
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
    executor,
    itemId,
    DEFAULT_USER_ID,
    updates.content,
    item.type === "note" ? NOTE_CONTENT_MAX : TEXT_MAX,
  );

  const [result] = await executor
    .update(items)
    .set({ ...updates, dateUpdated: new Date().toISOString() })
    .where(owned)
    .returning({ id: items.id });

  if (!result) throw new Error("Item not found");

  return result;
}

export async function deleteSchedule(
  executor: Executor,
  data: { scheduleId: string },
) {
  console.info(`Deleting schedule ${data.scheduleId}...`);

  // Verify the schedule belongs to the user
  const [owned] = await executor
    .select({ id: schedules.id })
    .from(schedules)
    .innerJoin(items, eq(items.id, schedules.itemId))
    .where(
      and(eq(schedules.id, data.scheduleId), eq(items.userId, DEFAULT_USER_ID)),
    );

  if (!owned) return;

  await executor.delete(schedules).where(eq(schedules.id, data.scheduleId));
}

export async function snoozeSchedule(
  executor: Executor,
  data: { scheduleId: string; duration: SnoozeDuration },
  timeZone: string,
) {
  const snoozedUntil = computeSnoozedUntil(data.duration, timeZone);
  const now = new Date().toISOString();
  console.info(`Snoozing schedule ${data.scheduleId} until ${snoozedUntil}...`);

  // Verify the schedule belongs to the user
  const [owned] = await executor
    .select({ id: schedules.id })
    .from(schedules)
    .innerJoin(items, eq(items.id, schedules.itemId))
    .where(
      and(eq(schedules.id, data.scheduleId), eq(items.userId, DEFAULT_USER_ID)),
    );

  if (!owned) return null;

  const [result] = await executor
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
}

export async function dismissSchedule(
  executor: Executor,
  data: { scheduleId: string },
) {
  const now = new Date().toISOString();
  console.info(`Dismissing schedule ${data.scheduleId}...`);

  // Verify the schedule belongs to the user
  const [current] = await executor
    .select({ schedule: schedules })
    .from(schedules)
    .innerJoin(items, eq(items.id, schedules.itemId))
    .where(
      and(eq(schedules.id, data.scheduleId), eq(items.userId, DEFAULT_USER_ID)),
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
      const result = await executor.transaction(async (tx) => {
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
  const result = await executor.transaction(async (tx) => {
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
}

export async function createEventWithSchedule(
  executor: Executor,
  data: {
    title: string;
    content?: string;
    date?: string;
    tagIds?: string[];
    reminderTime: string;
    rrule?: string;
    cloneOnFire?: boolean;
  },
  timeZone: string | null,
) {
  const scheduleId = `sch_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  console.info(`Creating event+schedule ${scheduleId}...`);

  const result = await executor.transaction(async (tx) => {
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
        timeZone: timeZone,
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
}
