import { createServerFn } from "@tanstack/react-start";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import z from "zod";
import { db } from "~/db";
import { items, itemTags, itemMetadata } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { checkContentLength, insertItem } from "~/features/items/server";
import { TagSummary } from "~/features/items/types";
import {
  NOTE_CONTENT_MAX,
  idString,
  isoDate,
  tagIdList,
} from "~/utils/validation";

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

// ─── List & Fetch ────────────────────────────────────────────────────

export const fetchNotes = createServerFn({ method: "GET" })
  .inputValidator(
    z.object({
      page: z.number().int().min(1).default(1),
      limit: z.number().int().min(1).max(100).default(50),
    }),
  )
  .handler(async ({ data }) => {
    const offset = (data.page - 1) * data.limit;

    const [countResult] = await db
      .select({ count: sql<number>`COUNT(*)` })
      .from(items)
      .where(and(eq(items.userId, DEFAULT_USER_ID), eq(items.type, "note")));

    const total = Number(countResult?.count ?? 0);

    const noteList = await db
      .select(noteColumns)
      .from(items)
      .where(and(eq(items.userId, DEFAULT_USER_ID), eq(items.type, "note")))
      .orderBy(desc(items.dateUpdated), asc(items.id))
      .limit(data.limit)
      .offset(offset);

    return {
      notes: noteList,
      total,
      page: data.page,
      totalPages: Math.ceil(total / data.limit),
    };
  });

export const fetchNotesForDate = createServerFn({ method: "GET" })
  .inputValidator(
    z.object({
      date: isoDate,
    }),
  )
  .handler(async ({ data }) => {
    return db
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
  });

export const fetchNotesByTag = createServerFn({ method: "GET" })
  .inputValidator(
    z.object({
      tagId: idString,
    }),
  )
  .handler(async ({ data }) => {
    return db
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
  });

export const fetchNote = createServerFn({ method: "GET" })
  .inputValidator(
    z.object({
      noteId: idString,
    }),
  )
  .handler(async ({ data }) => {
    const result = await db.query.items.findFirst({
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
  });

// ─── Create ──────────────────────────────────────────────────────────

export const createNote = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      content: z.string().min(1).max(NOTE_CONTENT_MAX),
      title: z.string().max(255).optional(),
      date: isoDate.optional(),
      tagIds: tagIdList.optional(),
    }),
  )
  .handler(async ({ data }) => {
    console.info("Creating note...");

    const result = await db.transaction(async (tx) => {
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
  });

// ─── Update ──────────────────────────────────────────────────────────

export const updateNote = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      id: idString,
      content: z.string().min(1).optional(),
      title: z.string().max(255).or(z.null()).optional(),
      date: isoDate.or(z.null()).optional(),
      tagIds: tagIdList.optional(),
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Updating note ${data.id}...`);

    const { id, tagIds, ...updates } = data;
    await checkContentLength(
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

    const result = await db.transaction(async (tx) => {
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
  });

// ─── Delete ──────────────────────────────────────────────────────────

export const deleteNote = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      noteId: idString,
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Deleting note ${data.noteId}...`);

    await db
      .delete(items)
      .where(
        and(
          eq(items.id, data.noteId),
          eq(items.userId, DEFAULT_USER_ID),
          eq(items.type, "note"),
        ),
      );
  });

// ─── Search ──────────────────────────────────────────────────────────

export const searchNotes = createServerFn({ method: "GET" })
  .inputValidator(
    z.object({
      query: z.string().min(1).max(1000),
      tagIds: tagIdList.optional(),
    }),
  )
  .handler(async ({ data }) => {
    const tsQuery = sql`plainto_tsquery('english', ${data.query})`;
    const likePattern = `%${data.query}%`;

    const hasTags = (data.tagIds ?? []).map(
      (tagId) =>
        sql`EXISTS (SELECT 1 FROM item_tags WHERE item_tags.item_id = "items"."id" AND item_tags.tag_id = ${tagId})`,
    );

    return db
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
          ...hasTags,
        ),
      )
      .orderBy(sql`rank DESC`, asc(items.id))
      .limit(50);
  });
