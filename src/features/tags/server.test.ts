// @vitest-environment node
import { asc } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { items, itemTags, tags } from "~/db/schema";
import { db, loadServerFns, resetDb } from "~/tests/server-harness";
import type * as Tags from "./server";

vi.mock("~/db", () => import("~/tests/server-harness"));

const { createTag, deleteTag, fetchTags, updateTag } = await loadServerFns<
  typeof Tags
>("~/features/tags/server");

const STAMP = "2026-01-01T00:00:00.000Z";

beforeEach(async () => {
  await resetDb();
  for (const [id, userId] of [
    ["home", "1"],
    ["work", "1"],
    ["not-mine", "2"],
  ]) {
    await db
      .insert(tags)
      .values({ id, name: id, userId, dateCreated: STAMP, updatedAt: STAMP });
  }
});

const readTags = () => db.select().from(tags).orderBy(asc(tags.id));

describe("pinning", () => {
  it("pins and unpins without changing the place in the list", async () => {
    await updateTag({ data: { id: "work", pinned: true } });
    const [home, work] = await fetchTags();
    expect(home).toMatchObject({ id: "home", datePinned: null });
    expect(work.datePinned).toEqual(expect.any(String));
    expect(work.updatedAt).toBe(STAMP);

    await updateTag({ data: { id: "work", pinned: false } });
    expect((await fetchTags())[1].datePinned).toBeNull();
  });

  it("keeps the pin when the tag is renamed", async () => {
    await updateTag({ data: { id: "work", pinned: true } });
    await updateTag({ data: { id: "work", name: "Job" } });

    const [first] = await fetchTags();
    expect(first).toMatchObject({ id: "work", name: "Job" });
    expect(first.datePinned).toEqual(expect.any(String));
  });

  it("does not pin another user's tag", async () => {
    await updateTag({ data: { id: "not-mine", pinned: true } });
    expect((await readTags()).map((tag) => tag.datePinned)).toEqual([
      null,
      null,
      null,
    ]);
  });
});

describe("archiving", () => {
  it("archives and unarchives, and changes nothing else", async () => {
    await updateTag({ data: { id: "work", pinned: true } });
    const before = await fetchTags();

    await updateTag({ data: { id: "work", archived: true } });
    const [home, work] = await fetchTags();
    expect(home).toEqual(before[0]);
    expect(work).toEqual({ ...before[1], dateArchived: expect.any(String) });

    await updateTag({ data: { id: "work", archived: false } });
    expect(await fetchTags()).toEqual(before);
  });

  it("unarchives a tag when its name is created again", async () => {
    const before = await readTags();
    await updateTag({ data: { id: "work", archived: true } });

    const created = await createTag({
      data: { name: "work", description: "Not used" },
    });

    expect(created).toMatchObject({ id: "work", dateArchived: null });
    expect(await readTags()).toEqual(before);
  });

  it("does not archive another user's tag", async () => {
    const before = await readTags();
    await updateTag({ data: { id: "not-mine", archived: true } });
    expect(await readTags()).toEqual(before);
  });
});

describe("deleteTag", () => {
  beforeEach(async () => {
    for (const type of ["task", "note", "event"]) {
      await db.insert(items).values({
        id: type,
        type,
        title: type,
        userId: "1",
        dateCreated: STAMP,
        dateUpdated: STAMP,
      });
      await db.insert(itemTags).values([
        { itemId: type, tagId: "home" },
        { itemId: type, tagId: "work" },
      ]);
    }
  });

  it("keeps the items and their other tags", async () => {
    const before = await db.select().from(items).orderBy(asc(items.id));

    await deleteTag({ data: { id: "work" } });

    expect((await readTags()).map((tag) => tag.id)).toEqual([
      "home",
      "not-mine",
    ]);
    expect(await db.select().from(items).orderBy(asc(items.id))).toEqual(
      before,
    );
    expect(
      await db
        .select({ itemId: itemTags.itemId, tagId: itemTags.tagId })
        .from(itemTags)
        .orderBy(asc(itemTags.itemId)),
    ).toEqual([
      { itemId: "event", tagId: "home" },
      { itemId: "note", tagId: "home" },
      { itemId: "task", tagId: "home" },
    ]);
  });

  it("does not delete another user's tag", async () => {
    await deleteTag({ data: { id: "not-mine" } });
    expect(await readTags()).toHaveLength(3);
  });
});
