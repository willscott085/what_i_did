// @vitest-environment node
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { items, itemTags, tags } from "~/db/schema";
import {
  db,
  loadServerFns,
  resetDb,
  setRequestTimeZone,
} from "~/tests/server-harness";
import type * as Tasks from "./server";

vi.mock("~/db", () => import("~/tests/server-harness"));

const {
  completeTask,
  createTask,
  fetchBacklogTasks,
  fetchInboxTasks,
  fetchTasksByTag,
  fetchTasksForDate,
  fetchTaskWithRelations,
  reorderTasks,
  reorderTasksInTag,
  updateTask,
} = await loadServerFns<typeof Tasks>("~/features/tasks/server");

const STAMP = "2026-01-01T00:00:00.000Z";

async function insertTask(
  id: string,
  values: Partial<typeof items.$inferInsert>,
) {
  await db.insert(items).values({
    id,
    type: "task",
    title: id,
    userId: "1",
    dateCreated: STAMP,
    dateUpdated: STAMP,
    ...values,
  });
}

beforeEach(resetDb);

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("completion day", () => {
  const NY = "America/New_York";
  const NZ = "Pacific/Auckland";

  // 2026-03-08 is 23 hours long in New York.
  it.each([
    [NY, "2026-03-08T04:59:59.999Z", "2026-03-07"],
    [NY, "2026-03-08T05:00:00.000Z", "2026-03-08"],
    [NY, "2026-03-09T03:59:59.999Z", "2026-03-08"],
    [NY, "2026-03-09T04:00:00.000Z", "2026-03-09"],
    [NZ, "2026-01-01T10:59:59.999Z", "2026-01-01"],
    [NZ, "2026-01-01T11:00:00.000Z", "2026-01-02"],
    [null, "2026-03-08T23:59:59.999Z", "2026-03-08"],
    [null, "2026-03-09T00:00:00.001Z", "2026-03-09"],
    // Legacy rows name their date, in every zone.
    [NY, "2026-03-08T00:00:00.000Z", "2026-03-08"],
    [NZ, "2026-03-08T00:00:00.000Z", "2026-03-08"],
    [null, "2026-03-08T00:00:00.000Z", "2026-03-08"],
  ])("in %s, %s is on %s only", async (zone, dateCompleted, expected) => {
    await insertTask("done", { dateCompleted });
    setRequestTimeZone(zone);
    const around = [-1, 0, 1].map((days) =>
      new Date(Date.parse(expected) + days * 86_400_000)
        .toISOString()
        .slice(0, 10),
    );

    const shownOn: string[] = [];
    for (const date of around) {
      const shown = await fetchTasksForDate({ data: { date } });
      if (shown.length) shownOn.push(date);
    }
    expect(shownOn).toEqual([expected]);
  });
});

describe("roll-forward", () => {
  // Already 2 January in Auckland, still the 1st in UTC.
  const NOW = "2026-01-01T23:00:00.000Z";
  const TODAY = "2026-01-02";

  const fetchers = [
    [
      "fetchTasksForDate",
      (date: string) => fetchTasksForDate({ data: { date } }),
    ],
    ["fetchInboxTasks", (_date: string) => fetchInboxTasks()],
  ] as const;

  const dates = async () =>
    Object.fromEntries(
      (await db.select().from(items)).map((row) => [row.id, row.date]),
    );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
  });

  it.each(fetchers)(
    "%s moves unfinished past tasks to the zone's today, in order",
    async (_name, fetch) => {
      await insertTask("today", { date: TODAY, sortOrder: "a5" });
      await insertTask("second", { date: "2025-12-01", sortOrder: "a1" });
      await insertTask("first", { date: "2026-01-01", sortOrder: "a0" });
      await insertTask("done", { date: "2026-01-01", dateCompleted: STAMP });
      await insertTask("future", { date: "2026-02-01" });
      await insertTask("theirs", { date: "2026-01-01", userId: "2" });
      setRequestTimeZone("Pacific/Auckland");

      await fetch(TODAY);

      expect(await dates()).toEqual({
        today: TODAY,
        first: TODAY,
        second: TODAY,
        done: "2026-01-01",
        future: "2026-02-01",
        theirs: "2026-01-01",
      });
      const order = (await db.select().from(items))
        .filter((row) => row.date === TODAY)
        .sort((a, b) => (a.sortOrder! < b.sortOrder! ? -1 : 1))
        .map((row) => row.id);
      expect(order).toEqual(["today", "first", "second"]);
    },
  );

  it.each(fetchers)("%s moves nothing without a zone", async (_name, fetch) => {
    await insertTask("stale", { date: "2025-12-01" });

    // The UTC date, which a fallback would treat as today.
    await fetch("2026-01-01");

    expect(await dates()).toEqual({ stale: "2025-12-01" });
  });

  it.each([
    ["moved to the future", { date: "2026-03-01" }],
    ["completed", { dateCompleted: NOW }],
  ])("leaves a task that was %s after it was read", async (_name, change) => {
    await insertTask("changed", { date: "2026-01-01", sortOrder: "a0" });
    await insertTask("stale", { date: "2026-01-01", sortOrder: "a1" });
    setRequestTimeZone("Pacific/Auckland");
    // The roll-forward write is the only raw statement on this path.
    const execute = db.execute.bind(db);
    const write = vi.spyOn(db, "execute").mockImplementationOnce((async (
      query: Parameters<typeof execute>[0],
    ) => {
      await db.update(items).set(change).where(eq(items.id, "changed"));
      return execute(query);
    }) as never);

    await fetchInboxTasks();

    expect(write).toHaveBeenCalled();
    expect(await dates()).toEqual({
      changed: "date" in change ? change.date : "2026-01-01",
      stale: TODAY,
    });
  });
});

it("lists a task's subtasks in the order they were added", async () => {
  await insertTask("parent", {});
  for (const [id, dateCreated] of [
    ["third", "2026-01-03T00:00:00.000Z"],
    ["second-b", "2026-01-02T00:00:00.000Z"],
    ["first", "2026-01-01T00:00:00.000Z"],
    ["second-a", "2026-01-02T00:00:00.000Z"],
  ]) {
    await insertTask(id, { parentItemId: "parent", dateCreated });
  }
  // A rewritten row moves in the table, so scan order is not creation order.
  await db.update(items).set({ title: "edited" }).where(eq(items.id, "first"));

  const task = await fetchTaskWithRelations({
    data: { taskId: "parent" },
  });

  expect(task!.subtasks.map((s) => s.id)).toEqual([
    "first",
    "second-a",
    "second-b",
    "third",
  ]);
});

describe("the order on a tag's page", () => {
  const inTag = async (tagId: string) =>
    (await fetchTasksByTag({ data: { tagId } })).tasks.map((t) => t.id);
  const inBacklog = async () => (await fetchBacklogTasks()).map((t) => t.id);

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
    for (const [i, id] of ["a", "b", "c"].entries()) {
      await insertTask(id, { sortOrder: `a${i}` });
      await db.insert(itemTags).values([
        { itemId: id, tagId: "home" },
        { itemId: id, tagId: "work" },
      ]);
    }
  });

  it("is separate from the other lists", async () => {
    await reorderTasksInTag({
      data: { tagId: "work", taskIds: ["c", "a", "b"] },
    });
    expect(await inTag("work")).toEqual(["c", "a", "b"]);
    expect(await inTag("home")).toEqual(["a", "b", "c"]);
    expect(await inBacklog()).toEqual(["a", "b", "c"]);

    await reorderTasks({ data: { taskIds: ["b", "c", "a"] } });
    expect(await inTag("work")).toEqual(["c", "a", "b"]);
    // Not ordered yet, so it follows the usual order.
    expect(await inTag("home")).toEqual(["b", "c", "a"]);
  });

  it("puts tasks that are new to the tag last, and keeps them there", async () => {
    await reorderTasksInTag({
      data: { tagId: "work", taskIds: ["c", "a", "b"] },
    });
    const { id: created } = await createTask({
      data: { title: "created", tagIds: ["work"] },
    });
    await insertTask("tagged", { sortOrder: "Zz" });
    await updateTask({ data: { id: "tagged", tagIds: ["work"] } });
    expect(await inTag("work")).toEqual(["c", "a", "b", created, "tagged"]);

    await reorderTasks({ data: { taskIds: ["tagged", created] } });
    expect(await inTag("work")).toEqual(["c", "a", "b", created, "tagged"]);
  });

  it("stays when a task is edited, or completed and reopened", async () => {
    await reorderTasksInTag({
      data: { tagId: "work", taskIds: ["c", "a", "b"] },
    });
    await updateTask({ data: { id: "c", tagIds: ["work"] } });
    expect(await inTag("work")).toEqual(["c", "a", "b"]);
    expect(await inTag("home")).toEqual(["a", "b"]);

    await completeTask({ data: { taskId: "c", dateCompleted: STAMP } });
    expect(await inTag("work")).toEqual(["a", "b", "c"]);
    await completeTask({ data: { taskId: "c", dateCompleted: null } });
    expect(await inTag("work")).toEqual(["c", "a", "b"]);

    await updateTask({ data: { id: "c", tagIds: [] } });
    expect(await inTag("work")).toEqual(["a", "b"]);
  });

  it("does not change another user's tasks", async () => {
    await insertTask("theirs", { userId: "2" });
    await db.insert(itemTags).values({ itemId: "theirs", tagId: "work" });
    await reorderTasksInTag({ data: { tagId: "work", taskIds: ["theirs"] } });

    const [link] = await db
      .select()
      .from(itemTags)
      .where(eq(itemTags.itemId, "theirs"));
    expect(link.sortOrder).toBeNull();
  });
});
