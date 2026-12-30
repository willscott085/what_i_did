// @vitest-environment node
import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { itemMetadata, items, itemTags, tags } from "~/db/schema";
import { XAI_URL, xaiReply } from "~/tests/mock/handlers";
import { server as network } from "~/tests/mock/node";
import { db, loadServerFns, resetDb } from "~/tests/server-harness";
import type * as AI from "./ai";
import type * as Notes from "./server";

vi.mock("~/db", () => import("~/tests/server-harness"));

vi.hoisted(() => {
  process.env.AI_PROVIDER = "xai";
  process.env.AI_API_KEY = "test-key";
});

const { fetchNotes, reorderNotes, searchNotes } = await loadServerFns<
  typeof Notes
>("~/features/notes/server");
const { processNoteWithAI } = await loadServerFns<typeof AI>(
  "~/features/notes/ai",
);

const STAMP = "2026-01-01T00:00:00.000Z";

async function insertItem(
  id: string,
  values: Partial<typeof items.$inferInsert> = {},
  tagIds: string[] = [],
) {
  await db.insert(items).values({
    id,
    type: "note",
    title: "",
    content: "Water the garden",
    userId: "1",
    dateCreated: STAMP,
    dateUpdated: STAMP,
    ...values,
  });
  for (const tagId of tagIds) {
    await db.insert(itemTags).values({ itemId: id, tagId });
  }
}

beforeEach(resetDb);

describe("tag filter", () => {
  beforeEach(async () => {
    for (const id of ["home", "work"]) {
      await db.insert(tags).values({
        id,
        name: id,
        userId: "1",
        dateCreated: STAMP,
        updatedAt: STAMP,
      });
    }
    await insertItem("both", {}, ["home", "work"]);
    await insertItem("home-only", {}, ["home"]);
    await insertItem("untagged");
    await insertItem("no-match", { content: "Buy milk" }, ["home", "work"]);
    await insertItem("a-task", { type: "task" }, ["home", "work"]);
    await insertItem("not-mine", { userId: "2" }, ["home", "work"]);
  });

  const search = async (tagIds?: string[]) => {
    const found = await searchNotes({
      data: { query: "garden", tagIds },
    });
    return found.map((note) => note.id).sort();
  };

  it("keeps the user, type and text filters", async () => {
    expect(await search(["home"])).toEqual(["both", "home-only"]);
  });

  it("filters the full list, and counts only the matches", async () => {
    const list = async (tagIds?: string[]) => {
      const page = await fetchNotes({ data: { page: 1, limit: 1, tagIds } });
      return { total: page.total, pages: page.totalPages };
    };

    expect(await list()).toEqual({ total: 4, pages: 4 });
    expect(await list(["home"])).toEqual({ total: 3, pages: 3 });
    expect(await list(["home", "work"])).toEqual({ total: 2, pages: 2 });
  });

  it("requires every tag", async () => {
    expect(await search(["home", "work"])).toEqual(["both"]);
  });

  it("returns all matching notes without tags", async () => {
    expect(await search()).toEqual(["both", "home-only", "untagged"]);
  });
});

describe("reorderNotes", () => {
  it("numbers only the user's notes, in the given order", async () => {
    await insertItem("a", { sortOrder: "a0" });
    await insertItem("b", { sortOrder: "a1" });
    await insertItem("a-task", { type: "task", sortOrder: "Zz" });
    await insertItem("not-mine", { userId: "2", sortOrder: "Zz" });

    await reorderNotes({ data: { noteIds: ["b", "a-task", "not-mine", "a"] } });

    const rows = await db
      .select({ id: items.id, sortOrder: items.sortOrder })
      .from(items)
      .orderBy(items.id);
    expect(rows).toEqual([
      { id: "a", sortOrder: "a3" },
      { id: "a-task", sortOrder: "Zz" },
      { id: "b", sortOrder: "a0" },
      { id: "not-mine", sortOrder: "Zz" },
    ]);
  });
});

describe("processNoteWithAI", () => {
  const LONG = "Water the garden before the heat arrives. ".repeat(3);

  /** Stands in for xAI. `onTitle` answers the title request. */
  function mockAI(onTitle: () => Promise<Response | string>) {
    network.use(
      http.post(XAI_URL, async ({ request }) => {
        const { messages } = (await request.json()) as {
          messages: { content: string }[];
        };
        const reply = messages[1].content.startsWith("Generate a title")
          ? await onTitle()
          : '["garden","heat"]';
        return typeof reply === "string" ? xaiReply(reply) : reply;
      }),
    );
  }

  async function readNote() {
    const [note] = await db.select().from(items).where(eq(items.id, "nte"));
    const [meta] = await db
      .select()
      .from(itemMetadata)
      .where(eq(itemMetadata.itemId, "nte"));
    return { title: note.title, keywords: meta.keywords };
  }

  const run = () => processNoteWithAI({ data: { noteId: "nte" } });

  beforeEach(async () => {
    await insertItem("nte", { content: LONG });
    await db.insert(itemMetadata).values({ itemId: "nte" });
  });

  it.each(["", "Untitled"])("titles a note titled %j", async (title) => {
    await db.update(items).set({ title });
    mockAI(async () => "Garden watering");

    expect(await run()).toEqual({ updated: true, title: "Garden watering" });
    expect(await readNote()).toEqual({
      title: "Garden watering",
      keywords: "garden, heat",
    });
  });

  it("does not overwrite a title typed while generating", async () => {
    mockAI(async () => {
      await db.update(items).set({ title: "My title" });
      return "Garden watering";
    });

    expect((await run()).title).toBeUndefined();
    expect(await readNote()).toEqual({
      title: "My title",
      keywords: "garden, heat",
    });
  });

  it("saves keywords when the title request fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockAI(async () => new HttpResponse(null, { status: 500 }));

    expect((await run()).updated).toBe(true);
    expect(await readNote()).toEqual({ title: "", keywords: "garden, heat" });
  });
});
