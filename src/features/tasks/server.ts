import { createServerFn } from "@tanstack/react-start";
import {
  and,
  asc,
  desc,
  eq,
  isNotNull,
  isNull,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import z from "zod";
import { db } from "~/db";
import { items, itemTags, tags } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import {
  checkContentLength,
  completedOnDate,
  insertItem,
  itemColumns,
  lastSortKey,
  reorderItems,
  rollForwardStaleTasks,
} from "~/features/items/server";
import { TagSummary } from "~/features/items/types";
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
import type { Task } from "./types";

// ─── Item → Task mapping ─────────────────────────────────────────────

function toTask(row: Record<string, unknown>): Task {
  const r = row as Record<string, unknown>;
  return {
    id: r.id as string,
    title: r.title as string,
    notes: (r.content as string | null) ?? null,
    dateCreated: r.dateCreated as string,
    dateCompleted: (r.dateCompleted as string | null) ?? null,
    startDate: (r.date as string | null) ?? null,
    userId: r.userId as string,
    parentTaskId: (r.parentItemId as string | null) ?? null,
    sortOrder: r.sortOrder as string,
    subtaskCount: r.subtaskCount as number,
    completedSubtaskCount: r.completedSubtaskCount as number,
    tags: r.tags as TagSummary[],
  };
}

// ─── List & Fetch ────────────────────────────────────────────────────

export const fetchInboxTasks = createServerFn({ method: "GET" }).handler(
  async () => {
    const timeZone = getRequestTimeZone();
    const todayStr = dateInZone(new Date(), timeZone ?? "UTC");
    if (timeZone) await rollForwardStaleTasks(DEFAULT_USER_ID, todayStr);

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
    return rows.map(toTask);
  },
);

export const completeTask = createServerFn({ method: "POST" })
  .validator(
    z.object({
      taskId: idString,
      dateCompleted: isoDatetime.or(z.null()),
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Completing task ${data.taskId}...`);

    const [result] = await db
      .update(items)
      .set({
        dateCompleted: data.dateCompleted,
        dateUpdated: new Date().toISOString(),
      })
      .where(
        and(
          eq(items.id, data.taskId),
          eq(items.userId, DEFAULT_USER_ID),
          eq(items.type, "task"),
        ),
      )
      .returning();

    if (!result) return null;

    return {
      id: result.id,
      title: result.title,
      notes: result.content ?? null,
      dateCreated: result.dateCreated,
      dateCompleted: result.dateCompleted ?? null,
      startDate: result.date ?? null,
      userId: result.userId,
      parentTaskId: result.parentItemId ?? null,
      sortOrder: result.sortOrder,
    };
  });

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
  .handler(async ({ data }) => {
    console.info(`Updating task ${data.id}...`);

    const { id, tagIds, notes: content, startDate: date, ...rest } = data;

    // Map task field names → item field names
    const updates: Record<string, unknown> = { ...rest };
    if (content !== undefined) updates.content = content;
    if (date !== undefined) updates.date = date;
    await checkContentLength(id, DEFAULT_USER_ID, content, TEXT_MAX);

    const result = await db.transaction(async (tx) => {
      const [itemResult] = await tx
        .update(items)
        .set({ ...updates, dateUpdated: new Date().toISOString() })
        .where(
          and(
            eq(items.id, id),
            eq(items.userId, DEFAULT_USER_ID),
            eq(items.type, "task"),
          ),
        )
        .returning();

      if (itemResult && tagIds !== undefined) {
        // Tags that stay keep their row, which holds the task's place there.
        await tx
          .delete(itemTags)
          .where(
            and(eq(itemTags.itemId, id), notInArray(itemTags.tagId, tagIds)),
          );

        if (tagIds.length > 0) {
          await tx
            .insert(itemTags)
            .values(tagIds.map((tagId) => ({ itemId: id, tagId })))
            .onConflictDoNothing();
        }
      }

      return itemResult;
    });

    return result;
  });

export const reorderTasks = createServerFn({ method: "POST" })
  .validator(
    z.object({
      taskIds: z.array(idString).min(1).max(10_000),
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Reordering ${data.taskIds.length} tasks...`);

    await reorderItems(DEFAULT_USER_ID, "task", data.taskIds);
  });

/** Order the tasks on a tag's page. Their order in other lists is separate. */
export const reorderTasksInTag = createServerFn({ method: "POST" })
  .validator(
    z.object({
      tagId: idString,
      taskIds: z.array(idString).min(1).max(10_000),
    }),
  )
  .handler(async ({ data: { tagId, taskIds } }) => {
    console.info(`Reordering ${taskIds.length} tasks in tag ${tagId}...`);

    const newKeys = generateNKeysBetween(null, null, taskIds.length);
    const valuesList = sql.join(
      taskIds.map((id, i) => sql`(${id}, ${newKeys[i]})`),
      sql`, `,
    );

    await db.execute(
      sql`UPDATE item_tags SET sort_order = v.sort_order
          FROM (VALUES ${valuesList}) AS v(id, sort_order), items
          WHERE item_tags.item_id = v.id AND item_tags.tag_id = ${tagId}
            AND items.id = v.id AND items.user_id = ${DEFAULT_USER_ID}
            AND items.type = 'task'`,
    );
  });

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
  .handler(async ({ data }) => {
    console.info("Creating task...");

    const result = await db.transaction((tx) =>
      insertItem(tx, {
        userId: DEFAULT_USER_ID,
        type: "task",
        title: data.title,
        content: data.notes,
        date: data.startDate,
        parentItemId: data.parentTaskId,
        tagIds: data.tagIds,
      }),
    );

    // Map raw item → Task shape
    return {
      ...result,
      notes: result.content,
      startDate: result.date,
      parentTaskId: result.parentItemId,
      subtaskCount: 0,
      completedSubtaskCount: 0,
      tags: [] as TagSummary[],
    };
  });

export const deleteTask = createServerFn({ method: "POST" })
  .validator(
    z.object({
      taskId: idString,
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Deleting task ${data.taskId}...`);

    await db.transaction(async (tx) => {
      await tx
        .delete(items)
        .where(
          and(
            eq(items.parentItemId, data.taskId),
            eq(items.userId, DEFAULT_USER_ID),
            eq(items.type, "task"),
          ),
        );

      await tx
        .delete(items)
        .where(
          and(
            eq(items.id, data.taskId),
            eq(items.userId, DEFAULT_USER_ID),
            eq(items.type, "task"),
          ),
        );
    });
  });

export const moveTaskToDate = createServerFn({ method: "POST" })
  .validator(
    z.object({
      taskId: idString,
      date: isoDate.or(z.null()),
      dateCompleted: isoDatetime.or(z.null()).optional(),
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Moving task ${data.taskId} to date ${data.date}...`);

    const lastKey = await lastSortKey(db, DEFAULT_USER_ID, "task", data.date);

    const updates: Record<string, unknown> = {
      date: data.date,
      sortOrder: generateKeyBetween(lastKey, null),
      dateUpdated: new Date().toISOString(),
    };
    if (data.dateCompleted !== undefined) {
      updates.dateCompleted = data.dateCompleted;
    }

    const [result] = await db
      .update(items)
      .set(updates)
      .where(
        and(
          eq(items.id, data.taskId),
          eq(items.userId, DEFAULT_USER_ID),
          eq(items.type, "task"),
        ),
      )
      .returning();

    return result;
  });

export const fetchTaskWithRelations = createServerFn({ method: "GET" })
  .validator(
    z.object({
      taskId: idString,
    }),
  )
  .handler(async ({ data }) => {
    const result = await db.query.items.findFirst({
      where: and(
        eq(items.id, data.taskId),
        eq(items.userId, DEFAULT_USER_ID),
        eq(items.type, "task"),
      ),
      with: {
        itemTags: {
          with: {
            tag: true,
          },
        },
        subtasks: {
          orderBy: (subtask) => [asc(subtask.dateCreated), asc(subtask.id)],
        },
      },
    });

    if (!result) return null;

    const completedSubtasks = result.subtasks.filter(
      (s) => s.dateCompleted !== null,
    );

    return {
      ...result,
      // Map to Task field names
      notes: result.content,
      startDate: result.date,
      parentTaskId: result.parentItemId,
      tags: result.itemTags.map((it) => it.tag),
      subtasks: result.subtasks.map((s) => ({
        ...s,
        notes: s.content,
        startDate: s.date,
        parentTaskId: s.parentItemId,
        subtaskCount: 0,
        completedSubtaskCount: 0,
        tags: [] as TagSummary[],
      })),
      subtaskCount: result.subtasks.length,
      completedSubtaskCount: completedSubtasks.length,
    };
  });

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

    return rows.map(toTask);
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
      await rollForwardStaleTasks(DEFAULT_USER_ID, data.date);
    }

    const rows = await db
      .select(itemColumns)
      .from(items)
      .where(
        and(
          eq(items.userId, DEFAULT_USER_ID),
          eq(items.type, "task"),
          isNull(items.parentItemId),
          or(
            and(isNull(items.dateCompleted), eq(items.date, data.date)),
            and(
              isNotNull(items.dateCompleted),
              completedOnDate(data.date, timeZone ?? "UTC"),
            ),
          ),
        ),
      )
      .orderBy(
        desc(isNull(items.dateCompleted)),
        sql`CASE WHEN ${items.dateCompleted} IS NOT NULL THEN 1 ELSE 0 END`,
        asc(items.sortOrder),
        asc(items.dateCompleted),
        asc(items.id),
      );
    return rows.map(toTask);
  });

export const fetchBacklogTasks = createServerFn({ method: "GET" }).handler(
  async () => {
    const rows = await db
      .select(itemColumns)
      .from(items)
      .where(
        and(
          eq(items.userId, DEFAULT_USER_ID),
          eq(items.type, "task"),
          isNull(items.parentItemId),
          isNull(items.date),
        ),
      )
      .orderBy(
        desc(isNull(items.dateCompleted)),
        sql`CASE WHEN ${items.dateCompleted} IS NOT NULL THEN 1 ELSE 0 END`,
        asc(items.sortOrder),
        asc(items.dateCompleted),
        asc(items.id),
      );
    return rows.map(toTask);
  },
);

export const fetchTasksByTag = createServerFn({ method: "GET" })
  .validator(
    z.object({
      tagId: idString,
    }),
  )
  .handler(async ({ data }) => {
    const [tag] = await db
      .select({ name: tags.name, description: tags.description })
      .from(tags)
      .where(and(eq(tags.id, data.tagId), eq(tags.userId, DEFAULT_USER_ID)));

    const rows = await db
      .select(itemColumns)
      .from(items)
      .innerJoin(itemTags, eq(itemTags.itemId, items.id))
      .where(
        and(
          eq(items.userId, DEFAULT_USER_ID),
          eq(items.type, "task"),
          eq(itemTags.tagId, data.tagId),
          isNull(items.parentItemId),
        ),
      )
      .orderBy(
        sql`CASE WHEN ${items.dateCompleted} IS NOT NULL THEN 1 ELSE 0 END`,
        // Nulls are last: a task that is new to the tag goes to the end.
        asc(itemTags.sortOrder),
        asc(items.sortOrder),
        asc(items.dateCompleted),
        asc(items.id),
      );

    return { tag: tag ?? null, tasks: rows.map(toTask) };
  });
