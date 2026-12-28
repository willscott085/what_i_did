// @vitest-environment node
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { items, schedules, tags } from "~/db/schema";
import type * as Notes from "~/features/notes/server";
import type * as Schedules from "~/features/schedules/server";
import type * as Tags from "~/features/tags/server";
import type * as Tasks from "~/features/tasks/server";
import { db, loadServerFns, resetDb } from "~/tests/server-harness";

vi.mock("~/db", () => import("~/tests/server-harness"));

const { updateTask } = await loadServerFns<typeof Tasks>(
  "~/features/tasks/server",
);
const { updateNote } = await loadServerFns<typeof Notes>(
  "~/features/notes/server",
);
const { createTag, updateTag } = await loadServerFns<typeof Tags>(
  "~/features/tags/server",
);
const { updateSchedule } = await loadServerFns<typeof Schedules>(
  "~/features/schedules/server",
);

const STAMP = "2026-01-01T00:00:00.000Z";

async function insertItem(type: string, content: string) {
  await db.insert(items).values({
    id: "itm",
    type,
    title: "Title",
    content,
    userId: "1",
    dateCreated: STAMP,
    dateUpdated: STAMP,
  });
}

beforeEach(resetDb);

describe("content over the limit", () => {
  const save = {
    task: (notes: string) =>
      updateTask({ data: { id: "itm", notes, userId: "1" } }),
    note: (content: string) =>
      updateNote({ data: { id: "itm", content, userId: "1" } }),
  };

  it.each([
    ["task", 1000],
    ["note", 500_000],
  ] as const)("lets a %s keep it but not grow", async (type, max) => {
    const long = "a".repeat(max + 10);
    await insertItem(type, long);

    await save[type](long);
    await expect(save[type](`${long}a`)).rejects.toThrow("longer than");
    await save[type](long.slice(1));
    await save[type]("a".repeat(max));
    await expect(save[type](long)).rejects.toThrow("longer than");

    const [row] = await db.select().from(items);
    expect(row.content).toHaveLength(max);
  });
});

describe("unsupported recurrence rules", () => {
  it("can be saved unchanged but not set", async () => {
    await insertItem("event", "");
    await db.insert(schedules).values({
      id: "sch",
      itemId: "itm",
      reminderTime: STAMP,
      rrule: "RRULE:FREQ=HOURLY",
      dateCreated: STAMP,
      dateUpdated: STAMP,
    });
    const update = (rrule: string) =>
      updateSchedule({
        data: { id: "sch", rrule, cloneOnFire: true, userId: "1" },
      });

    await expect(update("RRULE:FREQ=HOURLY")).resolves.toMatchObject({
      cloneOnFire: true,
    });
    await expect(update("RRULE:FREQ=MINUTELY")).rejects.toThrow();
  });
});

describe("tag names", () => {
  it("are unique per user", async () => {
    const first = await createTag({ data: { name: "work", userId: "1" } });
    const again = await createTag({ data: { name: "work", userId: "1" } });
    const other = await createTag({ data: { name: "home", userId: "1" } });
    await createTag({ data: { name: "work", userId: "2" } });

    expect(again).toEqual(first);
    await expect(
      updateTag({ data: { id: other.id, name: "work", userId: "1" } }),
    ).rejects.toThrow("already exists");
    await updateTag({ data: { id: first.id, name: "work", userId: "1" } });
    expect(
      await db.select().from(tags).where(eq(tags.name, "work")),
    ).toHaveLength(2);
  });
});
