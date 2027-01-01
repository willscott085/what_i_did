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
import { items, itemTags, tags } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import {
  addTags,
  checkContentLength,
  completedOnDate,
  contentColumn,
  insertItem,
  itemColumns,
  lastSortKey,
  reorderItems,
  applyWindow,
  type Executor,
  type ListWindow,
} from "~/features/items/server";
import { TagSummary } from "~/features/items/types";
import { TEXT_MAX } from "~/utils/validation";
import type { Task } from "./types";

// ─── Item → Task mapping ─────────────────────────────────────────────

export function toTask(row: Record<string, unknown>): Task {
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

/** For reads that want less than the whole list. */
type ListOptions = ListWindow & {
  openOnly?: boolean;
  /** Cut the content to this many characters. */
  contentMax?: number;
};

const listColumns = ({ contentMax }: ListOptions) => ({
  ...itemColumns,
  content: contentColumn(contentMax),
});

const openFilter = ({ openOnly }: ListOptions) =>
  openOnly ? isNull(items.dateCompleted) : undefined;

export async function completeTask(
  executor: Executor,
  data: {
    taskId: string;
    dateCompleted: string | null;
  },
) {
  console.info(`Completing task ${data.taskId}...`);

  const [result] = await executor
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
}

export async function updateTask(
  executor: Executor,
  data: {
    id: string;
    title?: string;
    notes?: string | null;
    startDate?: string | null;
    dateCompleted?: string | null;
    tagIds?: string[];
  },
) {
  console.info(`Updating task ${data.id}...`);

  const { id, tagIds, notes: content, startDate: date, ...rest } = data;

  // Map task field names → item field names
  const updates: Record<string, unknown> = { ...rest };
  if (content !== undefined) updates.content = content;
  if (date !== undefined) updates.date = date;
  await checkContentLength(executor, id, DEFAULT_USER_ID, content, TEXT_MAX);

  const result = await executor.transaction(async (tx) => {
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
      await addTags(tx, id, tagIds);
    }

    return itemResult;
  });

  return result;
}

export async function reorderTasks(
  executor: Executor,
  data: { taskIds: string[] },
) {
  console.info(`Reordering ${data.taskIds.length} tasks...`);

  await reorderItems(executor, DEFAULT_USER_ID, "task", data.taskIds);
}

/** Order the tasks on a tag's page. Their order in other lists is separate. */
export async function reorderTasksInTag(
  executor: Executor,
  { tagId, taskIds }: { tagId: string; taskIds: string[] },
) {
  console.info(`Reordering ${taskIds.length} tasks in tag ${tagId}...`);

  const newKeys = generateNKeysBetween(null, null, taskIds.length);
  const valuesList = sql.join(
    taskIds.map((id, i) => sql`(${id}, ${newKeys[i]})`),
    sql`, `,
  );

  await executor.execute(
    sql`UPDATE item_tags SET sort_order = v.sort_order
        FROM (VALUES ${valuesList}) AS v(id, sort_order), items
        WHERE item_tags.item_id = v.id AND item_tags.tag_id = ${tagId}
          AND items.id = v.id AND items.user_id = ${DEFAULT_USER_ID}
          AND items.type = 'task'`,
  );
}

export async function createTask(
  executor: Executor,
  data: {
    title: string;
    notes?: string;
    startDate?: string;
    parentTaskId?: string;
    tagIds?: string[];
  },
) {
  console.info("Creating task...");

  const result = await executor.transaction((tx) =>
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
}

export async function deleteTask(executor: Executor, data: { taskId: string }) {
  console.info(`Deleting task ${data.taskId}...`);

  await executor.transaction(async (tx) => {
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
}

export async function moveTaskToDate(
  executor: Executor,
  data: {
    taskId: string;
    date: string | null;
    dateCompleted?: string | null;
  },
) {
  console.info(`Moving task ${data.taskId} to date ${data.date}...`);

  const lastKey = await lastSortKey(
    executor,
    DEFAULT_USER_ID,
    "task",
    data.date,
  );

  const updates: Record<string, unknown> = {
    date: data.date,
    sortOrder: generateKeyBetween(lastKey, null),
    dateUpdated: new Date().toISOString(),
  };
  if (data.dateCompleted !== undefined) {
    updates.dateCompleted = data.dateCompleted;
  }

  const [result] = await executor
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
}

export async function fetchTaskWithRelations(
  executor: Executor,
  data: { taskId: string },
) {
  const result = await executor.query.items.findFirst({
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
}

export async function fetchTasksForDate(
  executor: Executor,
  data: {
    date: string;
    /** Also open tasks from earlier days, last: for reads that do not move them. */
    includeOverdue?: boolean;
  },
  timeZone: string,
  options: ListOptions = {},
) {
  const query = executor
    .select(listColumns(options))
    .from(items)
    .where(
      and(
        eq(items.userId, DEFAULT_USER_ID),
        eq(items.type, "task"),
        isNull(items.parentItemId),
        openFilter(options),
        or(
          and(
            isNull(items.dateCompleted),
            data.includeOverdue
              ? lte(items.date, data.date)
              : eq(items.date, data.date),
          ),
          and(
            isNotNull(items.dateCompleted),
            completedOnDate(data.date, timeZone),
          ),
        ),
      ),
    )
    .orderBy(
      desc(isNull(items.dateCompleted)),
      sql`CASE WHEN ${items.dateCompleted} IS NOT NULL THEN 1 ELSE 0 END`,
      ...(data.includeOverdue
        ? [
            sql`CASE WHEN ${items.dateCompleted} IS NULL AND ${items.date} < ${data.date} THEN 1 ELSE 0 END`,
          ]
        : []),
      asc(items.sortOrder),
      asc(items.dateCompleted),
      asc(items.id),
    )
    .$dynamic();
  const rows = await applyWindow(query, options);
  return rows.map(toTask);
}

export async function fetchBacklogTasks(
  executor: Executor,
  options: ListOptions = {},
) {
  const query = executor
    .select(listColumns(options))
    .from(items)
    .where(
      and(
        eq(items.userId, DEFAULT_USER_ID),
        eq(items.type, "task"),
        isNull(items.parentItemId),
        isNull(items.date),
        openFilter(options),
      ),
    )
    .orderBy(
      desc(isNull(items.dateCompleted)),
      sql`CASE WHEN ${items.dateCompleted} IS NOT NULL THEN 1 ELSE 0 END`,
      asc(items.sortOrder),
      asc(items.dateCompleted),
      asc(items.id),
    )
    .$dynamic();
  const rows = await applyWindow(query, options);
  return rows.map(toTask);
}

export async function fetchTasksByTag(
  executor: Executor,
  data: { tagId: string },
  options: ListOptions = {},
) {
  const [tag] = await executor
    .select({ name: tags.name, description: tags.description })
    .from(tags)
    .where(and(eq(tags.id, data.tagId), eq(tags.userId, DEFAULT_USER_ID)));

  const query = executor
    .select(listColumns(options))
    .from(items)
    .innerJoin(itemTags, eq(itemTags.itemId, items.id))
    .where(
      and(
        eq(items.userId, DEFAULT_USER_ID),
        eq(items.type, "task"),
        eq(itemTags.tagId, data.tagId),
        isNull(items.parentItemId),
        openFilter(options),
      ),
    )
    .orderBy(
      sql`CASE WHEN ${items.dateCompleted} IS NOT NULL THEN 1 ELSE 0 END`,
      // Null for every open task until the tag is ordered.
      asc(itemTags.sortOrder),
      asc(items.sortOrder),
      asc(items.dateCompleted),
      asc(items.id),
    )
    .$dynamic();
  const rows = await applyWindow(query, options);

  return { tag: tag ?? null, tasks: rows.map(toTask) };
}
