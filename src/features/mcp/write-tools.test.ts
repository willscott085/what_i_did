// @vitest-environment node
import { eq } from "drizzle-orm";
import {
  itemMetadata,
  items,
  itemTags,
  scheduleHistory,
  schedules,
  tags,
} from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { undoCalls } from "~/features/agent-activity/undo";
import type * as Notes from "~/features/notes/server";
import type * as Schedules from "~/features/schedules/server";
import type * as Tags from "~/features/tags/server";
import type * as Tasks from "~/features/tasks/server";
import {
  db,
  loadServerFns,
  resetDb,
  setRequestTimeZone,
} from "~/tests/server-harness";

vi.mock("~/db", () => import("~/tests/server-harness"));

let handleMcp: typeof import("./handler").handleMcp;

beforeAll(async () => {
  vi.stubEnv("MCP_ALLOW_WRITES", "true");
  vi.stubEnv("TZ", "Europe/London");
  vi.spyOn(console, "info").mockImplementation(() => {});
  ({ handleMcp } = await import("./handler"));
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
beforeEach(() => resetDb());

async function rpc(method: string, params: object) {
  const response = await handleMcp(
    new Request("http://app.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    "agent",
  );
  const body = await response.text();
  const data = body.startsWith("{")
    ? body
    : body
        .split("\n")
        .find((line) => line.startsWith("data: {"))!
        .slice(6);
  return JSON.parse(data);
}

async function call(name: string, args: object) {
  const { result, error } = await rpc("tools/call", { name, arguments: args });
  const text = String(error?.message ?? result.content[0].text);
  return { isError: Boolean(error ?? result.isError), text };
}

async function ok(name: string, args: object) {
  const { isError, text } = await call(name, args);
  expect(isError, text).toBe(false);
  return JSON.parse(text);
}

async function refused(name: string, args: object) {
  const { isError, text } = await call(name, args);
  expect(isError, text).toBe(true);
  return text;
}

const STAMP = "2026-12-01T00:00:00.000Z";

async function addItem(
  id: string,
  values: Partial<typeof items.$inferInsert> = {},
) {
  await db.insert(items).values({
    id,
    type: "note",
    title: id,
    content: "text",
    userId: DEFAULT_USER_ID,
    dateCreated: STAMP,
    dateUpdated: STAMP,
    ...values,
  });
}

async function stored(id: string) {
  const [item] = await db.select().from(items).where(eq(items.id, id));
  return item;
}

const ownerEdits = (id: string, content: string) =>
  db.update(items).set({ content }).where(eq(items.id, id));

describe("replacing content", () => {
  it("fails after the owner's edit, also after a title-only update", async () => {
    await addItem("n");
    const { contentVersion } = await ok("get_item", { id: "n" });
    await ownerEdits("n", "the owner's");

    const { item } = await ok("update_item", { id: "n", title: "new" });
    expect(item.contentVersion).toBeUndefined();
    for (const version of [contentVersion, item.dateUpdated, undefined]) {
      await refused("update_item", {
        id: "n",
        content: "agent's",
        contentVersion: version,
      });
    }
    expect((await stored("n")).content).toBe("the owner's");
  });

  it("is not possible from cut or appended results", async () => {
    await addItem("long", { content: "x".repeat(1000) });

    const { notes } = await ok("list_notes", {});
    const found = await ok("search_items", { query: "long" });
    const appended = await ok("update_item", {
      id: "long",
      appendContent: "y",
    });

    for (const result of [notes[0], found.items[0], appended.item]) {
      expect(result.contentVersion).toBeUndefined();
      await refused("update_item", {
        id: "long",
        content: "short",
        contentVersion: result.dateUpdated,
      });
    }
    expect((await stored("long")).content).toBe(`${"x".repeat(1000)}y`);
  });

  it("works with the version of an own write", async () => {
    const created = await ok("create_note", { content: "z".repeat(400) });
    const { id, contentVersion } = created.item;

    const replaced = await ok("update_item", {
      id,
      content: "next",
      contentVersion,
    });
    await ok("update_item", {
      id,
      content: "last",
      contentVersion: replaced.item.contentVersion,
    });
    expect((await stored(id)).content).toBe("last");
  });

  it("cannot stitch parts of two versions, or skip to the end", async () => {
    await addItem("big", { content: "a".repeat(120_000) });
    const first = await ok("get_item", { id: "big" });
    const next = {
      id: "big",
      offset: first.nextOffset,
      partToken: first.partToken,
    };

    expect(first.contentVersion).toBeUndefined();
    await refused("get_item", { id: "big", offset: 119_999 });
    await refused("get_item", { ...next, offset: 100_000 });
    await ownerEdits("big", "b".repeat(120_000));
    expect(await refused("get_item", next)).toContain("changed");
  });
});

it.each([
  ["2027-03-01T09:00", "2027-03-01T09:00:00.000Z"],
  ["2027-03-01T09:00+01:00", "2027-03-01T08:00:00.000Z"],
  ["2027-03-01T09:00Z", "2027-03-01T09:00:00.000Z"],
  ["2027-03-01T09:00:00+01:00", "2027-03-01T08:00:00.000Z"],
])("remindAt takes %s", async (remindAt, expected) => {
  const { reminder } = await ok("create_reminder", { title: "t", remindAt });

  expect(Date.parse(reminder.remindAt)).toBe(Date.parse(expected));
});

it("delete_item deletes an event only without a pending reminder", async () => {
  await addItem("e", { type: "event" });
  await db.insert(schedules).values({
    id: "s",
    itemId: "e",
    reminderTime: "2027-02-01T09:00:00.000Z",
    status: "snoozed",
    dateCreated: STAMP,
    dateUpdated: STAMP,
  });

  expect(await refused("delete_item", { id: "e" })).toContain(
    "delete_reminder",
  );
  await db.update(schedules).set({ status: "dismissed" });
  await ok("delete_item", { id: "e" });

  expect(await stored("e")).toBeUndefined();
});

it("update_item takes a null title only for a note", async () => {
  await addItem("n");
  await addItem("t", { type: "task" });

  await ok("update_item", { id: "n", title: null });
  await refused("update_item", { id: "t", title: null });

  expect((await stored("n")).title).toBe("");
  expect((await stored("t")).title).toBe("t");
});

// ─── Every write tool ────────────────────────────────────────────────

const DAY = "2099-01-05";
const LATER = "2099-06-01T09:00";

/** A row of every journaled table, and two entries in each list. */
async function seed() {
  const tag = { userId: DEFAULT_USER_ID, dateCreated: STAMP, updatedAt: STAMP };
  await db.insert(tags).values([
    { ...tag, id: "tg", name: "work" },
    { ...tag, id: "old", name: "old", dateArchived: STAMP },
  ]);
  const task = { type: "task", date: DAY };
  await addItem("t1", { ...task, sortOrder: "a0" });
  await addItem("t2", { ...task, sortOrder: "a1" });
  await addItem("sub", { type: "task", parentItemId: "t1" });
  await addItem("b1", { type: "task", sortOrder: "a0" });
  await addItem("b2", { type: "task", sortOrder: "a1" });
  await addItem("n1", { date: DAY, sortOrder: "a0" });
  await addItem("n2", { date: DAY, sortOrder: "a1" });
  await addItem("ev", { type: "event" });
  await db.insert(itemTags).values(
    ["t1", "t2", "n1", "ev"].map((itemId) => ({ itemId, tagId: "tg" })),
  );
  await db.insert(itemMetadata).values({ itemId: "n1", keywords: "k" });
  const reminder = {
    reminderTime: "2099-02-01T09:00:00.000Z",
    dateCreated: STAMP,
    dateUpdated: STAMP,
  };
  await db.insert(schedules).values([
    { ...reminder, id: "r", itemId: "ev", rrule: "FREQ=DAILY" },
    { ...reminder, id: "r1", itemId: "t1" },
  ]);
  await db.insert(scheduleHistory).values({
    id: "h",
    scheduleId: "r1",
    firedAt: STAMP,
    action: "task_created",
    createdItemId: "b1",
  });
}

async function snapshot() {
  const rows = [];
  for (const table of [
    tags,
    items,
    itemTags,
    itemMetadata,
    schedules,
    scheduleHistory,
  ]) {
    const all = await db.select().from(table);
    rows.push(all.map((row) => JSON.stringify(row)).sort());
  }
  return rows;
}

type Args = object | (() => Promise<object>);

/** Each write tool needs at least one. */
const CASES: Record<string, Args[]> = {
  create_task: [
    { title: "new", date: DAY, tagIds: ["tg"] },
    { title: "child", parentTaskId: "t1" },
  ],
  create_note: [{ content: "c", title: "x", date: DAY, tagIds: ["tg"] }],
  update_item: [
    async () => {
      const { contentVersion } = await ok("get_item", { id: "n1" });
      return { id: "n1", content: "new", contentVersion, tagIds: [] };
    },
    { id: "t1", date: null, completed: true, appendContent: "more" },
    { id: "ev", title: "renamed", tagIds: ["old"] },
  ],
  delete_item: [{ id: "t1" }, { id: "n1" }],
  reorder_items: [
    { view: "day", date: DAY, ids: ["t2", "t1"] },
    { view: "backlog", ids: ["b2", "b1"] },
    { view: "tag", tagId: "tg", ids: ["t2", "t1"] },
    { view: "notes", date: DAY, ids: ["n2", "n1"] },
  ],
  create_reminder: [
    { itemId: "t2", remindAt: LATER },
    { title: "alone", remindAt: LATER, tagIds: ["tg"], repeat: "FREQ=DAILY" },
  ],
  update_reminder: [
    { id: "r", remindAt: LATER, repeat: null, createTask: true },
  ],
  snooze_reminder: [{ id: "r", duration: "1h" }],
  dismiss_reminder: [{ id: "r" }, { id: "r1" }],
  delete_reminder: [{ id: "r1" }],
  create_tag: [{ name: "fresh" }, { name: "old" }],
  update_tag: [{ id: "tg", name: "renamed", pinned: true, archived: true }],
  delete_tag: [{ id: "tg" }],
};

async function writeTools(): Promise<string[]> {
  const { result } = await rpc("tools/list", {});
  return result.tools
    .filter(
      (tool: { annotations?: { readOnlyHint?: boolean } }) =>
        !tool.annotations?.readOnlyHint,
    )
    .map((tool: { name: string }) => tool.name);
}

it("journals every write tool, so that undo restores all rows", async () => {
  const fetched = vi.spyOn(globalThis, "fetch");
  const names = await writeTools();
  expect(names.sort()).toEqual(Object.keys(CASES).sort());

  for (const name of names) {
    for (const [i, args] of CASES[name].entries()) {
      await resetDb();
      await seed();
      const input = typeof args === "function" ? await args() : args;
      const before = await snapshot();

      const { callId } = await ok(name, input);
      expect(await snapshot(), `${name} ${i}`).not.toEqual(before);
      const { status } = await undoCalls([callId]);

      expect(status, `${name} ${i}`).toBe("undone");
      expect(await snapshot(), `${name} ${i}`).toEqual(before);
    }
  }
  // Such as to the AI provider.
  expect(fetched).not.toHaveBeenCalled();
}, 30_000);

it("takes no input that a tool does not name", async () => {
  await seed();
  const before = await snapshot();

  for (const name of await writeTools()) {
    const [args] = CASES[name];
    const input = typeof args === "function" ? await args() : args;
    expect(await refused(name, { ...input, extra: 1 })).toContain("extra");
  }
  expect(await snapshot()).toEqual(before);
});

it("keeps both of two appends at once", async () => {
  await addItem("n", { content: "start" });

  await Promise.all(
    ["-one", "-two"].map((appendContent) =>
      ok("update_item", { id: "n", appendContent }),
    ),
  );

  const { content } = await stored("n");
  expect(["start-one-two", "start-two-one"]).toContain(content);
});

it.each([
  ["2099-01-15T09:00", "2099-01-15T09:00:00.000Z"],
  ["2099-07-15T09:00", "2099-07-15T08:00:00.000Z"],
])("remindAt %s follows daylight saving", async (remindAt, expected) => {
  const { reminder } = await ok("create_reminder", { title: "t", remindAt });

  expect(reminder.remindAt).toBe(expected);
  const [row] = await db.select().from(schedules);
  expect(row.timeZone).toBe("Europe/London");
});

/** Rows without what differs between any two runs. */
async function comparableRows() {
  const rows = await snapshot();
  return rows.map((table) =>
    table
      .map((row) =>
        row
          .replace(/"(dateCreated|dateUpdated|updatedAt)":"[^"]*",?/g, "")
          .replace(/([a-z]+)_[0-9a-f-]{36}/g, "$1"),
      )
      .sort(),
  );
}

it("stores the same rows as the UI", async () => {
  const taskFns = await loadServerFns<typeof Tasks>(
    "~/features/tasks/server",
  );
  const noteFns = await loadServerFns<typeof Notes>(
    "~/features/notes/server",
  );
  const scheduleFns = await loadServerFns<typeof Schedules>(
    "~/features/schedules/server",
  );
  const tagFns = await loadServerFns<typeof Tags>("~/features/tags/server");
  const reminderTime = "2099-01-15T09:00:00.000Z";
  const task = { title: "task", tagIds: ["tg"] };
  const note = { title: "note", content: "text", date: DAY, tagIds: ["tg"] };
  const event = { title: "event", content: "text", tagIds: ["tg"] };

  await seed();
  setRequestTimeZone("Europe/London");
  await taskFns.createTask({
    data: { ...task, notes: "text", startDate: DAY },
  });
  await taskFns.createTask({ data: { title: "child", parentTaskId: "t1" } });
  await noteFns.createNote({ data: note });
  await scheduleFns.createEventWithSchedule({
    data: { ...event, reminderTime, rrule: "FREQ=DAILY", cloneOnFire: false },
  });
  await scheduleFns.createSchedule({
    data: { itemId: "t2", reminderTime, cloneOnFire: false },
  });
  await tagFns.createTag({ data: { name: "fresh", color: "#fff" } });
  const fromUi = await comparableRows();

  await resetDb();
  await seed();
  await ok("create_task", { ...task, content: "text", date: DAY });
  await ok("create_task", { title: "child", parentTaskId: "t1" });
  await ok("create_note", note);
  await ok("create_reminder", {
    ...event,
    remindAt: reminderTime,
    repeat: "FREQ=DAILY",
  });
  await ok("create_reminder", { itemId: "t2", remindAt: reminderTime });
  await ok("create_tag", { name: "fresh", color: "#fff" });

  expect(await comparableRows()).toEqual(fromUi);
});
