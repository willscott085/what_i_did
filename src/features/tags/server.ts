import { createServerFn } from "@tanstack/react-start";
import { and, asc, desc, eq, ne } from "drizzle-orm";
import z from "zod";
import { db } from "~/db";
import { tags } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { idString } from "~/utils/validation";

export const fetchTags = createServerFn({ method: "GET" }).handler(async () => {
  return db
    .select()
    .from(tags)
    .where(eq(tags.userId, DEFAULT_USER_ID))
    .orderBy(desc(tags.updatedAt), asc(tags.id));
});

export const createTag = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().min(1).max(50),
      description: z.string().max(500).optional(),
      color: z.string().max(50).optional(),
    }),
  )
  .handler(async ({ data }) => {
    console.info("Creating tag...");

    const id = `tag_${crypto.randomUUID()}`;

    const [tag] = await db
      .insert(tags)
      .values({
        id,
        name: data.name,
        description: data.description ?? null,
        color: data.color ?? null,
        userId: DEFAULT_USER_ID,
        dateCreated: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      // Return the tag that has this name, and restore it if it is archived.
      .onConflictDoUpdate({
        target: [tags.userId, tags.name],
        set: { dateArchived: null },
      })
      .returning();
    return tag;
  });

export const updateTag = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: idString,
      name: z.string().min(1).max(50).optional(),
      description: z.string().max(500).optional().nullable(),
      color: z.string().max(50).optional(),
      pinned: z.boolean().optional(),
      archived: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Updating tag ${data.id}...`);

    const { id, pinned, archived, ...updates } = data;
    const now = new Date().toISOString();

    if (updates.name !== undefined) {
      const [taken] = await db
        .select({ id: tags.id })
        .from(tags)
        .where(
          and(
            eq(tags.userId, DEFAULT_USER_ID),
            eq(tags.name, updates.name),
            ne(tags.id, id),
          ),
        );
      if (taken) throw new Error("A tag with this name already exists");
    }

    const result = await db
      .update(tags)
      .set({
        ...updates,
        // Pinning and archiving are not edits: the tag keeps its place in the
        // list.
        ...(pinned === undefined && archived === undefined
          ? { updatedAt: now }
          : {}),
        ...(pinned !== undefined && { datePinned: pinned ? now : null }),
        ...(archived !== undefined && { dateArchived: archived ? now : null }),
      })
      .where(and(eq(tags.id, id), eq(tags.userId, DEFAULT_USER_ID)))
      .returning();

    return result[0];
  });

export const deleteTag = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: idString,
    }),
  )
  .handler(async ({ data }) => {
    console.info(`Deleting tag ${data.id}...`);

    await db
      .delete(tags)
      .where(and(eq(tags.id, data.id), eq(tags.userId, DEFAULT_USER_ID)));
  });
