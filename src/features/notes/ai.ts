import { createServerFn } from "@tanstack/react-start";
import { and, eq } from "drizzle-orm";
import z from "zod";
import { db } from "~/db";
import { items, itemMetadata } from "~/db/schema";
import { getAIProvider } from "~/features/ai/provider";
import { idString } from "~/utils/validation";

export const processNoteWithAI = createServerFn({ method: "POST" })
  .inputValidator(z.object({ noteId: idString, userId: idString }))
  .handler(async ({ data }) => {
    const provider = getAIProvider();
    if (!provider) {
      console.info("AI provider not configured, skipping note processing");
      return { updated: false };
    }

    const note = await db.query.items.findFirst({
      where: and(
        eq(items.id, data.noteId),
        eq(items.userId, data.userId),
        eq(items.type, "note"),
      ),
    });

    if (!note) return { updated: false };

    try {
      // Only generate title if none was provided and content is long enough
      // Short one-liners don't need a summary title
      const content = note.content ?? "";
      const needsTitle =
        (!note.title || note.title === "Untitled") && content.length > 80;
      let title: string | undefined;
      if (needsTitle) {
        title = await provider.generateTitle(content);
        console.info(`AI generated title for ${data.noteId}: "${title}"`);
      }

      // Always generate keywords
      const keywords = await provider.generateKeywords(note.content ?? "");
      const keywordsStr = keywords.join(", ");
      console.info(
        `AI generated ${keywords.length} keywords for ${data.noteId}`,
      );

      // Update note title (if generated) and metadata keywords
      if (title) {
        await db
          .update(items)
          .set({ title, dateUpdated: new Date().toISOString() })
          .where(
            and(
              eq(items.id, data.noteId),
              eq(items.userId, data.userId),
              eq(items.type, "note"),
            ),
          );
      }

      await db
        .update(itemMetadata)
        .set({ keywords: keywordsStr })
        .where(eq(itemMetadata.itemId, data.noteId));

      return { updated: true, title };
    } catch (err) {
      console.error(`AI processing failed for note ${data.noteId}:`, err);
      return { updated: false };
    }
  });
