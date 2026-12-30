import { createServerFn } from "@tanstack/react-start";
import { and, eq, inArray } from "drizzle-orm";
import z from "zod";
import { db } from "~/db";
import { redactDbError } from "~/db/errors";
import { items, itemMetadata } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { getAIProvider } from "~/features/ai/provider";
import { AI_TITLE_MIN_CONTENT } from "~/features/notes/consts";
import { idString } from "~/utils/validation";

export const processNoteWithAI = createServerFn({ method: "POST" })
  .validator(z.object({ noteId: idString }))
  .handler(async ({ data }) => {
    const provider = getAIProvider();
    if (!provider) {
      console.info("AI provider not configured, skipping note processing");
      return { updated: false };
    }

    const note = await db.query.items.findFirst({
      where: and(
        eq(items.id, data.noteId),
        eq(items.userId, DEFAULT_USER_ID),
        eq(items.type, "note"),
      ),
    });

    if (!note) return { updated: false };

    const content = note.content ?? "";
    const isThisNote = and(
      eq(items.id, data.noteId),
      eq(items.userId, DEFAULT_USER_ID),
      eq(items.type, "note"),
    );

    // Only generate title if none was provided and content is long enough
    // Short one-liners don't need a summary title
    const saveTitle = async () => {
      const untitled = !note.title || note.title === "Untitled";
      if (!untitled || content.length <= AI_TITLE_MIN_CONTENT) return;

      const title = await provider.generateTitle(content);
      // The user may have typed a title while this was being generated.
      const [saved] = await db
        .update(items)
        .set({ title, dateUpdated: new Date().toISOString() })
        .where(and(isThisNote, inArray(items.title, ["", "Untitled"])))
        .returning({ title: items.title });
      if (saved) console.info(`AI generated title for ${data.noteId}`);
      return saved?.title;
    };

    // Always generate keywords
    const saveKeywords = async () => {
      const keywords = await provider.generateKeywords(content);
      await db
        .update(itemMetadata)
        .set({ keywords: keywords.join(", ") })
        .where(eq(itemMetadata.itemId, data.noteId));
      console.info(
        `AI generated ${keywords.length} keywords for ${data.noteId}`,
      );
    };

    const [title, keywords] = await Promise.allSettled([
      saveTitle(),
      saveKeywords(),
    ]);
    for (const result of [title, keywords]) {
      if (result.status === "rejected") {
        console.error(
          `AI processing failed for note ${data.noteId}:`,
          redactDbError(result.reason),
        );
      }
    }

    return {
      updated: title.status === "fulfilled" || keywords.status === "fulfilled",
      title: title.status === "fulfilled" ? title.value : undefined,
    };
  });
