import { and, asc, eq, isNull, lt, sql } from "drizzle-orm";
import { generateNKeysBetween } from "fractional-indexing";
import { db } from "~/db";
import { items } from "~/db/schema";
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

export async function rollForwardStaleTasks(userId: string, todayStr: string) {
  const isStale = and(
    eq(items.userId, userId),
    eq(items.type, "task"),
    isNull(items.dateCompleted),
    lt(items.date, todayStr),
  );

  const staleTasks = await db
    .select({ id: items.id })
    .from(items)
    .where(isStale)
    .orderBy(asc(items.sortOrder));

  if (staleTasks.length === 0) return;

  const [maxRow] = await db
    .select({ max: sql<string | null>`MAX(${items.sortOrder})` })
    .from(items)
    .where(
      and(
        eq(items.userId, userId),
        eq(items.type, "task"),
        isNull(items.dateCompleted),
        isNull(items.parentItemId),
        eq(items.date, todayStr),
      ),
    );

  const lastKey = maxRow?.max ?? null;
  const newKeys = generateNKeysBetween(lastKey, null, staleTasks.length);

  const valuesList = sql.join(
    staleTasks.map((t, i) => sql`(${t.id}, ${newKeys[i]})`),
    sql`, `,
  );

  // Re-check staleness here: a task may have been moved or completed since.
  await db.execute(
    sql`UPDATE items SET date = ${todayStr}, sort_order = v.sort_order
        FROM (VALUES ${valuesList}) AS v(id, sort_order)
        WHERE items.id = v.id AND ${isStale}`,
  );
}
