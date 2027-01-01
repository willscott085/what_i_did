import { and, asc, eq, sql } from "drizzle-orm";
import { itemMetadata, items } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { itemColumns, type Executor, type ItemType } from "./server";

/** One condition per tag: an item must have all of them. */
export function hasTags(tagIds: string[] = []) {
  return tagIds.map(
    (tagId) =>
      sql`EXISTS (SELECT 1 FROM item_tags WHERE item_tags.item_id = "items"."id" AND item_tags.tag_id = ${tagId})`,
  );
}

/** An item of any type with its tags and subtasks. */
export async function getItem(executor: Executor, data: { id: string }) {
  const [item] = await executor
    .select(itemColumns)
    .from(items)
    .where(and(eq(items.id, data.id), eq(items.userId, DEFAULT_USER_ID)));

  if (!item) return null;

  const subtasks = await executor
    .select(itemColumns)
    .from(items)
    .where(
      and(
        eq(items.parentItemId, data.id),
        eq(items.userId, DEFAULT_USER_ID),
        eq(items.type, "task"),
      ),
    )
    .orderBy(asc(items.dateCreated), asc(items.id));

  return { ...item, subtasks };
}

/** Items whose title, content or AI keywords match, best first. */
export async function searchItems(
  executor: Executor,
  data: {
    query: string;
    type?: ItemType;
    tagIds?: string[];
    limit: number;
    offset?: number;
    /** Cut the content to this many characters. */
    contentMax?: number;
  },
) {
  const tsQuery = sql`plainto_tsquery('english', ${data.query})`;
  // The query is text to find, so `%` and `_` in it are not wildcards.
  const likePattern = `%${data.query.replace(/[\\%_]/g, "\\$&")}%`;

  return executor
    .select({
      id: items.id,
      type: items.type,
      title: items.title,
      content:
        data.contentMax === undefined
          ? items.content
          : sql<
              string | null
            >`LEFT(${items.content}, ${data.contentMax})`.as("content"),
      date: items.date,
      dateCompleted: items.dateCompleted,
      parentItemId: items.parentItemId,
      sortOrder: items.sortOrder,
      userId: items.userId,
      dateCreated: items.dateCreated,
      dateUpdated: items.dateUpdated,
      tags: itemColumns.tags,
      rank: sql<number>`GREATEST(
        ts_rank(
          to_tsvector('english', COALESCE("items"."content", '') || ' ' || COALESCE("items"."title", '') || ' ' || COALESCE("item_metadata"."keywords", '')),
          ${tsQuery}
        ),
        CASE WHEN "items"."content" ILIKE ${likePattern} OR "items"."title" ILIKE ${likePattern} THEN 0.1 ELSE 0 END
      )`.as("rank"),
    })
    .from(items)
    .leftJoin(itemMetadata, eq(itemMetadata.itemId, items.id))
    .where(
      and(
        eq(items.userId, DEFAULT_USER_ID),
        data.type ? eq(items.type, data.type) : undefined,
        sql`(
          to_tsvector('english', COALESCE("items"."content", '') || ' ' || COALESCE("items"."title", '') || ' ' || COALESCE("item_metadata"."keywords", '')) @@ ${tsQuery}
          OR "items"."content" ILIKE ${likePattern}
          OR "items"."title" ILIKE ${likePattern}
        )`,
        ...hasTags(data.tagIds),
      ),
    )
    .orderBy(sql`rank DESC`, asc(items.id))
    .limit(data.limit)
    .offset(data.offset ?? 0);
}
