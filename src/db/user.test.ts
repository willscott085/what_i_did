// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Events from "~/features/events/server";
import type * as Notes from "~/features/notes/server";
import type * as Schedules from "~/features/schedules/server";
import type * as Tags from "~/features/tags/server";
import type * as Tasks from "~/features/tasks/server";
import { db, loadServerFns, resetDb } from "~/tests/server-harness";
import { items, itemTags, pushSubscriptions, tags } from "./schema";

vi.mock("~/db", () => import("~/tests/server-harness"));

const events = await loadServerFns<typeof Events>("~/features/events/server");
const notes = await loadServerFns<typeof Notes>("~/features/notes/server");
const schedules = await loadServerFns<typeof Schedules>(
  "~/features/schedules/server",
);
const tagFns = await loadServerFns<typeof Tags>("~/features/tags/server");
const tasks = await loadServerFns<typeof Tasks>("~/features/tasks/server");

const STAMP = "2026-01-01T00:00:00.000Z";
const OTHER = "2";
/** What a client might send to act as someone else. */
const spoof = <T extends object>(data: T) => ({ ...data, userId: OTHER });

beforeEach(async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  await resetDb();
  await db.insert(tags).values({
    id: "tag_other",
    name: "theirs",
    userId: OTHER,
    dateCreated: STAMP,
    updatedAt: STAMP,
  });
  for (const type of ["event", "task"]) {
    await db.insert(items).values({
      id: `${type}_other`,
      type,
      title: "theirs",
      userId: OTHER,
      dateCreated: STAMP,
      dateUpdated: STAMP,
    });
    await db
      .insert(itemTags)
      .values({ itemId: `${type}_other`, tagId: "tag_other" });
  }
});

describe("a client-sent userId is ignored", () => {
  it.each<[string, () => Promise<unknown>, unknown]>([
    ["fetchTags", () => tagFns.fetchTags({ data: spoof({}) } as never), []],
    [
      "fetchEventsByTag",
      () => events.fetchEventsByTag({ data: spoof({ tagId: "tag_other" }) }),
      [],
    ],
    [
      "fetchTaskWithRelations",
      () =>
        tasks.fetchTaskWithRelations({
          data: spoof({ taskId: "task_other" }),
        }),
      null,
    ],
  ])("%s does not read their rows", async (_name, read, empty) => {
    expect(await read()).toEqual(empty);
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      "updateTag",
      () =>
        tagFns.updateTag({ data: spoof({ id: "tag_other", name: "mine" }) }),
    ],
    ["deleteTag", () => tagFns.deleteTag({ data: spoof({ id: "tag_other" }) })],
    [
      "deleteTask",
      () => tasks.deleteTask({ data: spoof({ taskId: "task_other" }) }),
    ],
  ])("%s does not change their rows", async (_name, write) => {
    const before = [
      await db.select().from(tags),
      await db.select().from(items),
    ];

    await write();

    expect([
      await db.select().from(tags),
      await db.select().from(items),
    ]).toEqual(before);
  });

  it.each<[string, () => Promise<unknown>, () => Promise<{ userId: string }[]>]>(
    [
      [
        "createTag",
        () => tagFns.createTag({ data: spoof({ name: "new" }) }),
        () => db.select().from(tags),
      ],
      [
        "createTask",
        () => tasks.createTask({ data: spoof({ title: "new" }) }),
        () => db.select().from(items),
      ],
      [
        "createNote",
        () => notes.createNote({ data: spoof({ content: "new" }) }),
        () => db.select().from(items),
      ],
      [
        "createEventWithSchedule",
        () =>
          schedules.createEventWithSchedule({
            data: spoof({ title: "new", reminderTime: STAMP }),
          }),
        () => db.select().from(items),
      ],
      [
        "subscribePush",
        () =>
          schedules.subscribePush({
            data: spoof({
              endpoint: "https://fcm.googleapis.com/abc",
              p256dh: "k",
              auth: "a",
            }),
          }),
        () => db.select().from(pushSubscriptions),
      ],
    ],
  )("%s writes as the app's user", async (_name, write, rows) => {
    const theirs = (await rows()).filter((row) => row.userId === OTHER).length;

    await write();

    const owners = (await rows()).map((row) => row.userId).sort();
    expect(owners).toEqual(["1", ...Array(theirs).fill(OTHER)]);
  });
});
