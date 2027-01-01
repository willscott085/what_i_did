import { createServerFn } from "@tanstack/react-start";
import { and, asc, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import z from "zod";
import { db } from "~/db";
import { items } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { itemColumns, rollForwardStaleTasks } from "~/features/items/server";
import { getRequestTimeZone } from "~/utils/request-time-zone";
import { dateInZone } from "~/utils/time-zone";
import {
  TEXT_MAX,
  idString,
  isoDate,
  isoDatetime,
  tagIdList,
  titleString,
} from "~/utils/validation";
import * as operations from "./operations";

// ─── List & Fetch ────────────────────────────────────────────────────

export const fetchInboxTasks = createServerFn({ method: "GET" }).handler(
  async () => {
    const timeZone = getRequestTimeZone();
    const todayStr = dateInZone(new Date(), timeZone ?? "UTC");
    if (timeZone) await rollForwardStaleTasks(db, DEFAULT_USER_ID, todayStr);

    const rows = await db
      .select(itemColumns)
      .from(items)
      .where(
        and(
          eq(items.userId, DEFAULT_USER_ID),
          eq(items.type, "task"),
          isNull(items.parentItemId),
          or(isNull(items.date), lte(items.date, todayStr)),
        ),
      )
      .orderBy(
        desc(isNull(items.dateCompleted)),
        sql`CASE WHEN ${items.dateCompleted} IS NOT NULL THEN 1 ELSE 0 END`,
        asc(items.sortOrder),
        asc(items.dateCompleted),
        asc(items.id),
      );
    return rows.map(operations.toTask);
  },
);

export const completeTask = createServerFn({ method: "POST" })
  .validator(
    z.object({
      taskId: idString,
      dateCompleted: isoDatetime.or(z.null()),
    }),
  )
  .handler(({ data }) => operations.completeTask(db, data));

export const updateTask = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: idString,
      title: titleString.optional(),
      notes: z.string().or(z.null()).optional(),
      startDate: isoDate.or(z.null()).optional(),
      dateCompleted: isoDatetime.or(z.null()).optional(),
      tagIds: tagIdList.optional(),
    }),
  )
  .handler(({ data }) => operations.updateTask(db, data));

export const reorderTasks = createServerFn({ method: "POST" })
  .validator(
    z.object({
      taskIds: z.array(idString).min(1).max(10_000),
    }),
  )
  .handler(({ data }) => operations.reorderTasks(db, data));

/** Order the tasks on a tag's page. Their order in other lists is separate. */
export const reorderTasksInTag = createServerFn({ method: "POST" })
  .validator(
    z.object({
      tagId: idString,
      taskIds: z.array(idString).min(1).max(10_000),
    }),
  )
  .handler(({ data }) => operations.reorderTasksInTag(db, data));

export const createTask = createServerFn({ method: "POST" })
  .validator(
    z.object({
      title: titleString,
      notes: z.string().max(TEXT_MAX).optional(),
      startDate: isoDate.optional(),
      parentTaskId: idString.optional(),
      tagIds: tagIdList.optional(),
    }),
  )
  .handler(({ data }) => operations.createTask(db, data));

export const deleteTask = createServerFn({ method: "POST" })
  .validator(
    z.object({
      taskId: idString,
    }),
  )
  .handler(({ data }) => operations.deleteTask(db, data));

export const moveTaskToDate = createServerFn({ method: "POST" })
  .validator(
    z.object({
      taskId: idString,
      date: isoDate.or(z.null()),
      dateCompleted: isoDatetime.or(z.null()).optional(),
    }),
  )
  .handler(({ data }) => operations.moveTaskToDate(db, data));

export const fetchTaskWithRelations = createServerFn({ method: "GET" })
  .validator(
    z.object({
      taskId: idString,
    }),
  )
  .handler(({ data }) => operations.fetchTaskWithRelations(db, data));

export const fetchSubtasks = createServerFn({ method: "GET" })
  .validator(
    z.object({
      parentTaskId: idString,
    }),
  )
  .handler(async ({ data }) => {
    const rows = await db
      .select(itemColumns)
      .from(items)
      .where(
        and(
          eq(items.parentItemId, data.parentTaskId),
          eq(items.userId, DEFAULT_USER_ID),
          eq(items.type, "task"),
        ),
      )
      .orderBy(asc(items.dateCompleted), asc(items.dateCreated), asc(items.id));

    return rows.map(operations.toTask);
  });

// ─── Calendar & Day View queries ─────────────────────────────────────

export const fetchTasksForDate = createServerFn({ method: "GET" })
  .validator(
    z.object({
      date: isoDate,
    }),
  )
  .handler(async ({ data }) => {
    const timeZone = getRequestTimeZone();
    if (timeZone && data.date === dateInZone(new Date(), timeZone)) {
      await rollForwardStaleTasks(db, DEFAULT_USER_ID, data.date);
    }
    return operations.fetchTasksForDate(db, data, timeZone ?? "UTC");
  });

export const fetchBacklogTasks = createServerFn({ method: "GET" }).handler(() =>
  operations.fetchBacklogTasks(db),
);

export const fetchTasksByTag = createServerFn({ method: "GET" })
  .validator(
    z.object({
      tagId: idString,
    }),
  )
  .handler(({ data }) => operations.fetchTasksByTag(db, data));
