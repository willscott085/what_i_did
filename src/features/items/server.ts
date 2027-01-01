import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  notInArray,
  sql,
} from "drizzle-orm";
import type { PgSelect } from "drizzle-orm/pg-core";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import type { db } from "~/db";
import { items, itemTags } from "~/db/schema";
import { TagSummary } from "~/features/items/types";
import { instantInZone } from "~/utils/time-zone";

// ─── Computed columns ────────────────────────────────────────────────

export const itemColumns = {
  id: items.id,
  type: items.type,
  title: items.title,
  content: items.content,
  date: items.date,
  dateCompleted: items.dateCompleted,
  parentItemId: items.parentItemId,
  sortOrder: items.sortOrder,
  userId: items.userId,
  dateCreated: items.dateCreated,
  dateUpdated: items.dateUpdated,
  subtaskCount:
    sql<number>`(SELECT COUNT(*) FROM items st WHERE st.parent_item_id = "items"."id")`.as(
      "subtask_count",
    ),
  completedSubtaskCount:
    sql<number>`(SELECT COUNT(*) FROM items st WHERE st.parent_item_id = "items"."id" AND st.date_completed IS NOT NULL)`.as(
      "completed_subtask_count",
    ),
  tags: sql<
    TagSummary[]
  >`(SELECT COALESCE(json_agg(json_build_object('id', t.id, 'name', t.name) ORDER BY t.name), '[]') FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = "items"."id")`.as(
    "tags",
  ),
};

/** Which part of a list to read. Without these, all of it. */
export type ListWindow = { limit?: number; offset?: number };

export function applyWindow<Query extends PgSelect>(
  query: Query,
  { limit, offset }: ListWindow,
) {
  if (limit !== undefined) query.limit(limit);
  if (offset) query.offset(offset);
  return query;
}

/** The content, cut to `max` characters if it is given. */
export function contentColumn(max?: number) {
  return max === undefined
    ? items.content
    : sql<string | null>`LEFT(${items.content}, ${max})`.as("content");
}

// ─── Create ──────────────────────────────────────────────────────────

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** The database or an open transaction on it. */
export type Executor = Pick<
  Transaction,
  | "select"
  | "insert"
  | "update"
  | "delete"
  | "execute"
  | "query"
  | "transaction"
>;
export type ItemType = "task" | "note" | "event";

const ID_PREFIX: Record<ItemType, string> = {
  task: "tsk",
  note: "nte",
  event: "evt",
};

/** Highest sort key among the open top-level items on a date (or undated). */
export async function lastSortKey(
  executor: Pick<Transaction, "select">,
  userId: string,
  type: ItemType,
  date: string | null,
): Promise<string | null> {
  const [row] = await executor
    .select({ max: sql<string | null>`MAX(${items.sortOrder})` })
    .from(items)
    .where(
      and(
        eq(items.userId, userId),
        eq(items.type, type),
        isNull(items.parentItemId),
        isNull(items.dateCompleted),
        date ? eq(items.date, date) : isNull(items.date),
      ),
    );
  return row?.max ?? null;
}

/**
 * Add tags to an item that may have some of them. In a tag whose tasks have
 * their own order, the item goes to the end.
 */
export async function addTags(
  tx: Transaction,
  itemId: string,
  tagIds: string[],
) {
  if (tagIds.length === 0) return;

  const lastKeys = await tx
    .select({
      tagId: itemTags.tagId,
      key: sql<string | null>`MAX(${itemTags.sortOrder})`,
    })
    .from(itemTags)
    .where(inArray(itemTags.tagId, tagIds))
    .groupBy(itemTags.tagId);
  const lastKeyByTag = new Map(lastKeys.map(({ tagId, key }) => [tagId, key]));

  await tx
    .insert(itemTags)
    .values(
      tagIds.map((tagId) => {
        const lastKey = lastKeyByTag.get(tagId);
        return {
          itemId,
          tagId,
          sortOrder: lastKey ? generateKeyBetween(lastKey, null) : null,
        };
      }),
    )
    .onConflictDoNothing();
}

/** Replace an item's tags. One that stays keeps its row, and so its place. */
export async function setTags(
  tx: Transaction,
  itemId: string,
  tagIds: string[],
) {
  await tx
    .delete(itemTags)
    .where(
      and(eq(itemTags.itemId, itemId), notInArray(itemTags.tagId, tagIds)),
    );
  await addTags(tx, itemId, tagIds);
}

/** Insert an item with its tags, last in the list for its date. */
export async function insertItem(
  tx: Transaction,
  item: {
    userId: string;
    type: ItemType;
    title: string;
    content?: string | null;
    date?: string | null;
    parentItemId?: string | null;
    tagIds?: string[];
  },
) {
  const { tagIds = [], ...values } = item;
  const id = `${ID_PREFIX[item.type]}_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const lastKey = await lastSortKey(
    tx,
    item.userId,
    item.type,
    item.date ?? null,
  );

  const [created] = await tx
    .insert(items)
    .values({
      ...values,
      id,
      sortOrder: generateKeyBetween(lastKey, null),
      dateCreated: now,
      dateUpdated: now,
    })
    .returning();

  await addTags(tx, id, tagIds);

  return created;
}

// ─── Reorder ─────────────────────────────────────────────────────────

/** Number a user's items of one type in the given order. */
export async function reorderItems(
  executor: Executor,
  userId: string,
  type: ItemType,
  ids: string[],
) {
  const newKeys = generateNKeysBetween(null, null, ids.length);

  const valuesList = sql.join(
    ids.map((id, i) => sql`(${id}, ${newKeys[i]})`),
    sql`, `,
  );

  await executor.execute(
    sql`UPDATE items SET sort_order = v.sort_order
        FROM (VALUES ${valuesList}) AS v(id, sort_order)
        WHERE items.id = v.id AND items.user_id = ${userId} AND items.type = ${type}`,
  );
}

// ─── Content length ──────────────────────────────────────────────────

/**
 * Enforce a length limit on an edit. Content already over the limit (a task
 * cloned from a long note, say) can still be saved as long as it does not grow.
 */
export async function checkContentLength(
  executor: Executor,
  id: string,
  userId: string,
  content: string | null | undefined,
  max: number,
) {
  if (!content || content.length <= max) return;

  const [stored] = await executor
    .select({ content: items.content })
    .from(items)
    .where(and(eq(items.id, id), eq(items.userId, userId)));

  if (content.length > (stored?.content?.length ?? 0)) {
    throw new Error(`Content cannot be longer than ${max} characters`);
  }
}

// ─── Completion day ──────────────────────────────────────────────────

/**
 * Whether an item was completed on a calendar date in a zone. Moving a
 * completed task used to store the target date as exact UTC midnight; those
 * rows keep that date in every zone.
 */
export function completedOnDate(date: string, timeZone: string) {
  const start = instantInZone(date, timeZone).toISOString();
  const end = instantInZone(date, timeZone, { days: 1 }).toISOString();

  return sql`CASE
    WHEN ${items.dateCompleted} LIKE '%T00:00:00.000Z'
      THEN ${items.dateCompleted} = ${`${date}T00:00:00.000Z`}
    ELSE CAST(${items.dateCompleted} AS timestamptz) >= ${start}::timestamptz
      AND CAST(${items.dateCompleted} AS timestamptz) < ${end}::timestamptz
  END`;
}

// ─── Roll forward stale tasks ────────────────────────────────────────

export async function rollForwardStaleTasks(
  executor: Executor,
  userId: string,
  todayStr: string,
) {
  const isStale = and(
    eq(items.userId, userId),
    eq(items.type, "task"),
    isNull(items.dateCompleted),
    lt(items.date, todayStr),
  );

  const staleTasks = await executor
    .select({ id: items.id })
    .from(items)
    .where(isStale)
    .orderBy(asc(items.sortOrder), asc(items.id));

  if (staleTasks.length === 0) return;

  const lastKey = await lastSortKey(executor, userId, "task", todayStr);
  const newKeys = generateNKeysBetween(lastKey, null, staleTasks.length);

  const valuesList = sql.join(
    staleTasks.map((t, i) => sql`(${t.id}, ${newKeys[i]})`),
    sql`, `,
  );

  // Re-check staleness here: a task may have been moved or completed since.
  await executor.execute(
    sql`UPDATE items SET date = ${todayStr}, sort_order = v.sort_order
        FROM (VALUES ${valuesList}) AS v(id, sort_order)
        WHERE items.id = v.id AND ${isStale}`,
  );
}
