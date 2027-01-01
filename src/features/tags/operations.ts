import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import { tags } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import {
  applyWindow,
  type Executor,
  type ListWindow,
} from "~/features/items/server";

export async function fetchTags(
  executor: Executor,
  options: ListWindow & { activeOnly?: boolean } = {},
) {
  const query = executor
    .select()
    .from(tags)
    .where(
      and(
        eq(tags.userId, DEFAULT_USER_ID),
        options.activeOnly ? isNull(tags.dateArchived) : undefined,
      ),
    )
    .orderBy(desc(tags.updatedAt), asc(tags.id))
    .$dynamic();
  return applyWindow(query, options);
}

export async function createTag(
  executor: Executor,
  data: {
    name: string;
    description?: string;
    color?: string;
  },
) {
  console.info("Creating tag...");

  const id = `tag_${crypto.randomUUID()}`;

  const [tag] = await executor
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
}

export async function updateTag(
  executor: Executor,
  data: {
    id: string;
    name?: string;
    description?: string | null;
    color?: string;
    pinned?: boolean;
    archived?: boolean;
  },
) {
  console.info(`Updating tag ${data.id}...`);

  const { id, pinned, archived, ...updates } = data;
  const now = new Date().toISOString();

  if (updates.name !== undefined) {
    const [taken] = await executor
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

  const result = await executor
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
}

export async function deleteTag(executor: Executor, data: { id: string }) {
  console.info(`Deleting tag ${data.id}...`);

  await executor
    .delete(tags)
    .where(and(eq(tags.id, data.id), eq(tags.userId, DEFAULT_USER_ID)));
}
