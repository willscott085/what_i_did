import { createServerFn } from "@tanstack/react-start";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import z from "zod";
import { db } from "~/db";
import { items, itemTags } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { idString } from "~/utils/validation";
import type { Event } from "./types";

/** Map a relational query result to the Event shape */
function toEvent(
  r: typeof items.$inferSelect & {
    itemTags: { tag: { id: string; name: string } }[];
  },
): Event {
  return {
    id: r.id,
    title: r.title,
    content: r.content,
    date: r.date,
    sortOrder: r.sortOrder,
    userId: r.userId,
    dateCreated: r.dateCreated,
    dateUpdated: r.dateUpdated,
    tags: r.itemTags
      .map((it) => ({ id: it.tag.id, name: it.tag.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// ─── List & Fetch ────────────────────────────────────────────────────

export const fetchEventsByTag = createServerFn({ method: "GET" })
  .inputValidator(
    z.object({
      tagId: idString,
    }),
  )
  .handler(async ({ data }) => {
    // Step 1: find event IDs that have this tag
    const matchingIds = await db
      .select({ id: items.id })
      .from(items)
      .innerJoin(itemTags, eq(itemTags.itemId, items.id))
      .where(
        and(
          eq(items.userId, DEFAULT_USER_ID),
          eq(items.type, "event"),
          eq(itemTags.tagId, data.tagId),
        ),
      );

    if (matchingIds.length === 0) return [];

    // Step 2: fetch those events with all their tags eagerly loaded
    const results = await db.query.items.findMany({
      where: inArray(
        items.id,
        matchingIds.map((r) => r.id),
      ),
      orderBy: [desc(items.dateCreated), asc(items.id)],
      with: { itemTags: { with: { tag: true } } },
    });
    return results.map(toEvent);
  });
