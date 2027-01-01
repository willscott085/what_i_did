import { and, asc, desc, eq, sql } from "drizzle-orm";
import { items, itemTags, itemMetadata } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import {
  checkContentLength,
  insertItem,
  reorderItems,
  type Executor,
} from "~/features/items/server";
import { TagSummary } from "~/features/items/types";
import { NOTE_CONTENT_MAX } from "~/utils/validation";

const noteColumns = {
  id: items.id,
  content: sql<string>`COALESCE(${items.content}, '')`.as("content"),
  title: items.title,
  date: items.date,
  sortOrder: items.sortOrder,
  userId: items.userId,
  dateCreated: items.dateCreated,
  dateUpdated: items.dateUpdated,
  tags: sql<
    TagSummary[]
  >`(SELECT COALESCE(json_agg(json_build_object('id', t.id, 'name', t.name) ORDER BY t.name), '[]') FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = "items"."id")`.as(
    "tags",
  ),
};

/** One condition per tag: a note must have all of them. */
function hasTags(tagIds: string[] = []) {
  return tagIds.map(
    (tagId) =>
      sql`EXISTS (SELECT 1 FROM item_tags WHERE item_tags.item_id = "items"."id" AND item_tags.tag_id = ${tagId})`,
  );
}

export async function fetchNotes(
  executor: Executor,
  data: {
    page: number;
    limit: number;
    tagIds?: string[];
  },
) {
  const offset = (data.page - 1) * data.limit;
  const matches = and(
    eq(items.userId, DEFAULT_USER_ID),
    eq(items.type, "note"),
    ...hasTags(data.tagIds),
  );

  const [countResult] = await executor
    .select({ count: sql<number>`COUNT(*)` })
    .from(items)
    .where(matches);

  const total = Number(countResult?.count ?? 0);

  const noteList = await executor
    .select(noteColumns)
    .from(items)
    .where(matches)
    .orderBy(desc(items.dateUpdated), asc(items.id))
    .limit(data.limit)
    .offset(offset);

  return {
    notes: noteList,
    total,
    page: data.page,
    totalPages: Math.ceil(total / data.limit),
  };
}

export async function fetchNotesForDate(
  executor: Executor,
  data: { date: string },
) {
  return executor
    .select(noteColumns)
    .from(items)
    .where(
      and(
        eq(items.userId, DEFAULT_USER_ID),
        eq(items.type, "note"),
        eq(items.date, data.date),
      ),
    )
    .orderBy(asc(items.sortOrder), asc(items.id));
}

export async function fetchNotesByTag(
  executor: Executor,
  data: { tagId: string },
) {
  return executor
    .select(noteColumns)
    .from(items)
    .innerJoin(itemTags, eq(itemTags.itemId, items.id))
    .where(
      and(
        eq(items.userId, DEFAULT_USER_ID),
        eq(items.type, "note"),
        eq(itemTags.tagId, data.tagId),
      ),
    )
    .orderBy(desc(items.dateUpdated), asc(items.id));
}

export async function fetchNote(executor: Executor, data: { noteId: string }) {
  const result = await executor.query.items.findFirst({
    where: and(
      eq(items.id, data.noteId),
      eq(items.userId, DEFAULT_USER_ID),
      eq(items.type, "note"),
    ),
    with: {
      itemTags: {
        with: {
          tag: true,
        },
      },
      metadata: true,
    },
  });

  if (!result) return null;

  return {
    ...result,
    content: result.content ?? "",
    tags: result.itemTags.map((it) => it.tag),
    metadata: result.metadata,
  };
}

export async function createNote(
  executor: Executor,
  data: {
    content: string;
    title?: string;
    date?: string;
    tagIds?: string[];
  },
) {
  console.info("Creating note...");

  const result = await executor.transaction(async (tx) => {
    const noteResult = await insertItem(tx, {
      userId: DEFAULT_USER_ID,
      type: "note",
      title: data.title ?? "",
      content: data.content,
      date: data.date,
      tagIds: data.tagIds,
    });

    // Create empty metadata row for AI to fill later
    await tx.insert(itemMetadata).values({ itemId: noteResult.id });

    return noteResult;
  });

  return result;
}

export async function updateNote(
  executor: Executor,
  data: {
    id: string;
    content?: string;
    title?: string | null;
    date?: string | null;
    tagIds?: string[];
  },
) {
  console.info(`Updating note ${data.id}...`);

  const { id, tagIds, ...updates } = data;
  await checkContentLength(
    executor,
    id,
    DEFAULT_USER_ID,
    updates.content,
    NOTE_CONTENT_MAX,
  );

  // Ensure title is never null (items.title is NOT NULL)
  if (updates.title === null) {
    updates.title = "";
  }

  const setValues: Record<string, unknown> = {
    ...updates,
    dateUpdated: new Date().toISOString(),
  };

  const result = await executor.transaction(async (tx) => {
    const [noteResult] = await tx
      .update(items)
      .set(setValues)
      .where(
        and(
          eq(items.id, id),
          eq(items.userId, DEFAULT_USER_ID),
          eq(items.type, "note"),
        ),
      )
      .returning();

    if (noteResult && tagIds !== undefined) {
      await tx.delete(itemTags).where(eq(itemTags.itemId, id));

      if (tagIds.length > 0) {
        await tx
          .insert(itemTags)
          .values(tagIds.map((tagId) => ({ itemId: id, tagId })));
      }
    }

    return noteResult;
  });

  return result;
}

export async function reorderNotes(
  executor: Executor,
  data: { noteIds: string[] },
) {
  console.info(`Reordering ${data.noteIds.length} notes...`);
  await reorderItems(executor, DEFAULT_USER_ID, "note", data.noteIds);
}

export async function deleteNote(executor: Executor, data: { noteId: string }) {
  console.info(`Deleting note ${data.noteId}...`);

  await executor
    .delete(items)
    .where(
      and(
        eq(items.id, data.noteId),
        eq(items.userId, DEFAULT_USER_ID),
        eq(items.type, "note"),
      ),
    );
}

export async function searchNotes(
  executor: Executor,
  data: { query: string; tagIds?: string[] },
) {
  const tsQuery = sql`plainto_tsquery('english', ${data.query})`;
  const likePattern = `%${data.query}%`;

  return executor
    .select({
      ...noteColumns,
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
        eq(items.type, "note"),
        sql`(
          to_tsvector('english', COALESCE("items"."content", '') || ' ' || COALESCE("items"."title", '') || ' ' || COALESCE("item_metadata"."keywords", '')) @@ ${tsQuery}
          OR "items"."content" ILIKE ${likePattern}
          OR "items"."title" ILIKE ${likePattern}
        )`,
        ...hasTags(data.tagIds),
      ),
    )
    .orderBy(sql`rank DESC`, asc(items.id))
    .limit(50);
}
