// @vitest-environment node
import { asc, sql } from "drizzle-orm";
import { db as appDb } from "~/db";
import {
  agentCalls,
  agentChanges,
  itemMetadata,
  items,
  itemTags,
  scheduleHistory,
  schedules,
  tags,
} from "~/db/schema";
import { rollForwardStaleTasks } from "~/features/items/server";
import { db, resetDb } from "~/tests/server-harness";
import { agentWrite } from "./agent-write";
import { fetchUndoneBy } from "./history";
import { undoCalls } from "./undo";

vi.mock("~/db", () => import("~/tests/server-harness"));

const STAMP = "2026-01-01T00:00:00.000Z";
const FUTURE = "2999-01-01T09:00:00.000Z";

const snapshot = async () => ({
  items: await db.select().from(items).orderBy(asc(items.id)),
  itemTags: await db
    .select()
    .from(itemTags)
    .orderBy(asc(itemTags.itemId), asc(itemTags.tagId)),
  itemMetadata: await db
    .select()
    .from(itemMetadata)
    .orderBy(asc(itemMetadata.itemId)),
  schedules: await db.select().from(schedules).orderBy(asc(schedules.id)),
  history: await db
    .select()
    .from(scheduleHistory)
    .orderBy(asc(scheduleHistory.id)),
  tags: await db.select().from(tags).orderBy(asc(tags.id)),
});

/** An agent write in plain SQL. Returns the id of the call. */
async function write(statement: string) {
  const { callId } = await agentWrite(
    { tool: "test", actor: "token.access" },
    (tx) => tx.execute(sql.raw(statement)),
  );
  return callId;
}
const own = (statement: string) => db.execute(sql.raw(statement));

/** As the owner does: read the conflicts, then accept them. */
async function force(ids: string[]) {
  const seen = await undoCalls(ids);
  if (seen.status !== "conflict") return seen;
  return undoCalls(ids, { force: seen.token });
}

beforeEach(async () => {
  await resetDb();
  const item = {
    type: "task",
    userId: "1",
    dateCreated: STAMP,
    dateUpdated: STAMP,
  };
  const tag = { userId: "1", dateCreated: STAMP, updatedAt: STAMP };
  await db.insert(items).values([
    { ...item, id: "parent", title: "Parent", content: 'ü "\\n" \n 😀' },
    { ...item, id: "clone", title: "Clone" },
  ]);
  await db
    .insert(items)
    .values({ ...item, id: "sub", title: "Sub", parentItemId: "parent" });
  await db.insert(tags).values([
    { ...tag, id: "a", name: "A" },
    { ...tag, id: "b", name: "B" },
  ]);
  await db.insert(itemTags).values([
    { itemId: "parent", tagId: "a", sortOrder: "a0" },
    { itemId: "sub", tagId: "b" },
  ]);
  await db.insert(itemMetadata).values({
    itemId: "parent",
    keywords: "k",
    embedding: Buffer.from([0, 255, 92]),
  });
  await db.insert(schedules).values({
    id: "sch",
    itemId: "parent",
    reminderTime: FUTURE,
    cloneOnFire: true,
    dateCreated: STAMP,
    dateUpdated: STAMP,
  });
  await db.insert(scheduleHistory).values({
    id: "shx",
    scheduleId: "sch",
    firedAt: STAMP,
    action: "task_created",
    createdItemId: "clone",
  });
});

describe("undo", () => {
  it("restores cascaded deletes, and can be undone and redone", async () => {
    const before = await snapshot();
    const calls = [
      await write("UPDATE items SET title = 'x', content = NULL"),
      await write("DELETE FROM items WHERE id = 'clone'"),
      await write("DELETE FROM tags WHERE id = 'a'"),
      await write("DELETE FROM items WHERE id = 'parent'"),
      await write(
        `INSERT INTO items (id, type, title, user_id, date_created, date_updated)
         VALUES ('new', 'task', 'New', '1', '${STAMP}', '${STAMP}');`,
      ),
      await write("UPDATE items SET title = 'Newer' WHERE id = 'new'"),
    ];
    const after = await snapshot();

    const undo = await undoCalls(calls);
    expect(undo).toMatchObject({ status: "undone", reminders: [] });
    expect(await snapshot()).toEqual(before);
    if (undo.status !== "undone") return;
    expect((await fetchUndoneBy(appDb)).get(calls[0])).toBe(undo.callId);

    const redo = await undoCalls([undo.callId]);
    expect(redo.status).toBe("undone");
    expect(await snapshot()).toEqual(after);
    expect((await fetchUndoneBy(appDb)).has(calls[0])).toBe(false);

    // Everything since the first call, with the undo and the redo.
    const all = await db.select({ id: agentCalls.id }).from(agentCalls);
    const last = await undoCalls(all.map(({ id }) => id));
    expect(last.status).toBe("undone");
    expect(await snapshot()).toEqual(before);
  });

  it("restores tags that swapped names", async () => {
    const before = await snapshot();
    const call = await write("UPDATE tags SET name = id || '!'");
    const swap = [
      await write("UPDATE tags SET name = 'B' WHERE id = 'a'"),
      await write("UPDATE tags SET name = 'A' WHERE id = 'b'"),
    ];
    const swapped = await snapshot();
    const undo = await undoCalls([call, ...swap]);
    expect(await snapshot()).toEqual(before);
    if (undo.status === "undone") await undoCalls([undo.callId]);
    expect(await snapshot()).toEqual(swapped);
  });

  it("stops at a later edit, and overrides it only when told to", async () => {
    const call = await write(
      "UPDATE items SET title = 'agent', sort_order = 'a5' WHERE id = 'sub'",
    );
    await own("UPDATE items SET title = 'owner' WHERE id = 'sub'");
    const edited = await snapshot();

    expect(await undoCalls([call])).toEqual({
      status: "conflict",
      problems: [
        {
          table: "items",
          key: { id: "sub" },
          label: "owner",
          reason: "changed",
          columns: ["title"],
        },
      ],
      token: expect.any(String),
    });
    expect(await snapshot()).toEqual(edited);

    const forced = await force([call]);
    expect((await snapshot()).items.find((i) => i.id === "sub")).toMatchObject({
      title: "Sub",
      sortOrder: "a0",
    });
    if (forced.status === "undone") await undoCalls([forced.callId]);
    expect(await snapshot()).toEqual(edited);
  });

  it("does not override what changed after the conflicts were shown", async () => {
    const call = await write("UPDATE items SET title = 'agent' WHERE id = 'sub'");
    await own("UPDATE items SET title = 'owner' WHERE id = 'sub'");
    const seen = await undoCalls([call]);
    if (seen.status !== "conflict") throw new Error("Expected a conflict");

    // The same row, column and reason, with a newer value.
    await own("UPDATE items SET title = 'newer' WHERE id = 'sub'");
    const edited = await snapshot();
    const again = await undoCalls([call], { force: seen.token });
    expect(again).toMatchObject({
      status: "conflict",
      problems: [{ label: "newer" }],
    });
    expect(await snapshot()).toEqual(edited);

    if (again.status !== "conflict") return;
    expect(
      (await undoCalls([call], { force: again.token })).status,
    ).toBe("undone");
  });

  it("does not override a row gained or edited since the list", async () => {
    const call = await write(
      `INSERT INTO items (id, type, title, user_id, date_created, date_updated)
       VALUES ('new', 'task', 'New', '1', '${STAMP}', '${STAMP}')`,
    );
    await own("UPDATE items SET parent_item_id = 'new' WHERE id = 'clone'");
    const seen = await undoCalls([call]);
    if (seen.status !== "conflict") throw new Error("Expected a conflict");

    await own("UPDATE items SET content = 'mine' WHERE id = 'clone'");
    const edited = await snapshot();
    expect(await undoCalls([call], { force: seen.token })).toMatchObject({
      status: "conflict",
    });
    expect(await snapshot()).toEqual(edited);
  });

  it("names what would be lost", async () => {
    const call = await write(
      `INSERT INTO items (id, type, title, user_id, date_created, date_updated)
       VALUES ('new', 'note', '', '1', '${STAMP}', '${STAMP}')`,
    );
    await own(`UPDATE items SET content = '${"x".repeat(500)}' WHERE id = 'new'`);
    await own("INSERT INTO item_tags VALUES ('new', 'a')");
    await own("INSERT INTO item_metadata (item_id) VALUES ('new')");
    await own(`INSERT INTO schedules (id, item_id, reminder_time, date_created, date_updated)
      VALUES ('mine', 'new', '${FUTURE}', '${STAMP}', '${STAMP}')`);

    const result = await undoCalls([call]);
    if (result.status !== "conflict") throw new Error("Expected a conflict");
    const label = "x".repeat(100);
    expect(result.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: "items", label }),
        expect.objectContaining({ table: "item_tags", label, tag: "A" }),
        expect.objectContaining({ table: "schedules", label }),
      ]),
    );
  });

  it("names an item that is gone, and a reminder whose row is gone", async () => {
    const link = await write("DELETE FROM item_tags WHERE item_id = 'sub'");
    await write("UPDATE items SET title = 'Seen' WHERE id = 'sub'");
    await own("DELETE FROM items WHERE id = 'sub'");
    expect(await undoCalls([link])).toMatchObject({
      problems: [{ reason: "item-deleted", label: "Seen", tag: "B" }],
    });

    // The owner's delete is not recorded, so only the history has the item.
    await write(`INSERT INTO schedules (id, item_id, reminder_time, date_created, date_updated)
      VALUES ('new', 'parent', '${FUTURE}', '${STAMP}', '${STAMP}')`);
    const edit = await write(
      "UPDATE schedules SET clone_on_fire = true WHERE id = 'new'",
    );
    await own("DELETE FROM schedules WHERE id = 'new'");
    expect(await undoCalls([edit])).toMatchObject({
      problems: [{ table: "schedules", reason: "deleted", label: "Parent" }],
    });
  });

  it("sees an edit between two calls", async () => {
    const first = await write("UPDATE items SET title = '1' WHERE id = 'sub'");
    await own("UPDATE items SET title = '2' WHERE id = 'sub'");
    const last = await write("UPDATE items SET title = '3' WHERE id = 'sub'");

    expect(await undoCalls([first, last])).toMatchObject({
      status: "conflict",
      problems: [{ reason: "changed", columns: ["title"] }],
    });
  });

  it("reports what a row to be removed has gained", async () => {
    const call = await write(
      `INSERT INTO items (id, type, title, user_id, date_created, date_updated)
       VALUES ('new', 'task', 'New', '1', '${STAMP}', '${STAMP}')`,
    );
    const before = await snapshot();
    await own("INSERT INTO item_tags VALUES ('new', 'a')");
    await own("UPDATE items SET parent_item_id = 'new' WHERE id = 'clone'");
    const gained = await snapshot();

    const result = await undoCalls([call]);
    expect(result).toMatchObject({
      status: "conflict",
      problems: [
        { table: "items", key: { id: "clone" }, reason: "gained" },
        { table: "item_tags", reason: "gained" },
      ],
    });
    const forced = await force([call]);
    expect((await snapshot()).items.map((i) => i.id)).toEqual([
      "parent",
      "sub",
    ]);
    if (forced.status === "undone") await undoCalls([forced.callId]);
    expect(await snapshot()).toEqual(gained);
    expect(before.items).toHaveLength(4);
  });

  it("leaves a link that the owner added back", async () => {
    const add = await write("INSERT INTO item_tags VALUES ('clone', 'a')");
    const remove = await write("DELETE FROM item_tags WHERE item_id = 'clone'");
    await own("INSERT INTO item_tags VALUES ('clone', 'a')");
    const before = await snapshot();

    expect((await undoCalls([add, remove])).status).toBe("undone");
    expect(await snapshot()).toEqual(before);
  });

  it("says what cannot be restored, also when forced", async () => {
    const tag = await write("DELETE FROM tags WHERE id = 'a'");
    await own(`INSERT INTO tags (id, name, user_id, date_created, updated_at)
      VALUES ('c', 'A', '1', '${STAMP}', '${STAMP}')`);
    const reminder = await write("DELETE FROM schedules WHERE id = 'sch'");
    await own("DELETE FROM items WHERE id = 'parent'");
    const before = await snapshot();

    expect(await force([tag])).toMatchObject({
      status: "impossible",
      problems: [{ label: "A", reason: "name-taken" }],
    });
    expect(await force([reminder])).toMatchObject({
      status: "impossible",
      problems: [{ table: "schedules", reason: "parent-deleted" }],
    });
    expect(await snapshot()).toEqual(before);
  });

  it("restores a task without a tag that is gone", async () => {
    const call = await write("DELETE FROM items WHERE id = 'parent'");
    await own("DELETE FROM tags WHERE id = 'a'");

    expect(await undoCalls([call])).toMatchObject({
      status: "conflict",
      problems: [{ reason: "tag-deleted", key: { tag_id: "a" } }],
    });
    expect((await force([call])).status).toBe("undone");
    expect((await snapshot()).items).toHaveLength(3);
  });

  it("drops a tag link whose item is gone, when told to", async () => {
    const call = await write("UPDATE items SET title = 'x' WHERE id = 'clone'");
    const link = await write("DELETE FROM item_tags WHERE item_id = 'sub'");
    await own("DELETE FROM items WHERE id = 'sub'");
    // Its tag too: still one problem for the one link.
    await own("DELETE FROM tags WHERE id = 'b'");

    expect(await undoCalls([call, link])).toMatchObject({
      status: "conflict",
      problems: [{ table: "item_tags" }],
    });
    await db.insert(tags).values({
      id: "b",
      name: "B",
      userId: "1",
      dateCreated: STAMP,
      updatedAt: STAMP,
    });
    expect(await undoCalls([call, link])).toMatchObject({
      status: "conflict",
      problems: [{ reason: "item-deleted", key: { item_id: "sub" } }],
    });
    expect((await force([call, link])).status).toBe(
      "undone",
    );
    const after = await snapshot();
    expect(after.items.find((i) => i.id === "clone")?.title).toBe("Clone");
    expect(after.itemTags.map((row) => row.itemId)).toEqual(["parent"]);
  });

  it("keeps a new order, unless the date goes back too", async () => {
    const call = await write(
      "UPDATE items SET title = 'agent', sort_order = 'a5' WHERE id = 'sub'",
    );
    await own("UPDATE items SET sort_order = 'a9' WHERE id = 'sub'");

    expect((await undoCalls([call])).status).toBe("undone");
    expect((await snapshot()).items.find((i) => i.id === "sub")).toMatchObject({
      title: "Sub",
      sortOrder: "a9",
    });
  });

  it("does not count a roll-forward as a later change", async () => {
    const move = () =>
      write(
        `UPDATE items SET date = '2020-01-01', date_updated = '${FUTURE}' WHERE id = 'sub'`,
      );
    const call = await move();
    await rollForwardStaleTasks(appDb, "1", "2020-02-01");
    expect((await undoCalls([call])).status).toBe("undone");
    expect((await snapshot()).items.find((i) => i.id === "sub")?.date).toBe(
      null,
    );

    // A later date that the owner chose is a change.
    const again = await move();
    await own(
      `UPDATE items SET date = '2020-03-01', date_updated = '${STAMP}' WHERE id = 'sub'`,
    );
    expect(await undoCalls([again])).toMatchObject({
      status: "conflict",
      problems: [{ columns: ["date"] }],
    });
  });

  it("keeps a subtask that it moves out of a removed item", async () => {
    await own("UPDATE tags SET name = 'Old' WHERE id = 'a'");
    const before = await snapshot();
    const calls = [
      await write(
        `INSERT INTO items (id, type, title, user_id, date_created, date_updated)
         VALUES ('new', 'task', 'New', '1', '${STAMP}', '${STAMP}')`,
      ),
      await write("UPDATE items SET parent_item_id = 'new' WHERE id = 'sub'"),
      // A name that moves to another tag.
      await write("UPDATE tags SET name = 'Renamed' WHERE id = 'a'"),
      await write(`INSERT INTO tags (id, name, user_id, date_created, updated_at)
        VALUES ('c', 'Old', '1', '${STAMP}', '${STAMP}')`),
    ];
    const after = await snapshot();

    const undo = await undoCalls(calls);
    expect(undo.status).toBe("undone");
    expect(await snapshot()).toEqual(before);
    if (undo.status !== "undone") return;
    expect((await undoCalls([undo.callId])).status).toBe("undone");
    expect(await snapshot()).toEqual(after);
  });

  it("does not let a restored reminder fire late", async () => {
    await own(`UPDATE schedules SET reminder_time = '${STAMP}'`);
    await own(`INSERT INTO schedules (id, item_id, reminder_time, rrule, date_created, date_updated)
      VALUES ('daily', 'clone', '${STAMP}', 'FREQ=DAILY', '${STAMP}', '${STAMP}')`);
    const call = await write("DELETE FROM schedules");

    const result = await undoCalls([call]);
    expect(result).toMatchObject({
      status: "undone",
      reminders: [
        { id: "sch", status: "dismissed", label: "Parent" },
        { id: "daily", status: "active", label: "Clone" },
      ],
    });
    const [daily, once] = (await snapshot()).schedules;
    expect(Date.parse(daily.reminderTime)).toBeGreaterThan(Date.now());
    expect(daily.reminderTime).toMatch(/T00:00:00.000Z$/);
    expect(once.status).toBe("dismissed");
  });

  it("reports a row that was deleted since, and leaves it gone", async () => {
    const call = await write("UPDATE items SET title = 'x' WHERE id = 'sub'");
    await own("DELETE FROM items WHERE id = 'sub'");
    const before = await snapshot();

    expect(await undoCalls([call])).toMatchObject({
      status: "conflict",
      problems: [{ table: "items", key: { id: "sub" }, reason: "deleted" }],
    });
    expect((await force([call])).status).toBe("undone");
    expect(await snapshot()).toEqual(before);
  });

  it("does not let a restored snooze fire late", async () => {
    const snoozed = `status = 'snoozed', snoozed_until = '${STAMP}'`;
    await own(`UPDATE schedules SET ${snoozed}`);
    await own(`INSERT INTO schedules (id, item_id, reminder_time, rrule, status, snoozed_until, date_created, date_updated)
      VALUES ('daily', 'clone', '${FUTURE}', 'FREQ=DAILY', 'snoozed', '${STAMP}', '${STAMP}', '${STAMP}')`);
    const call = await write("DELETE FROM schedules");

    expect(await undoCalls([call])).toMatchObject({
      status: "undone",
      reminders: [
        { id: "sch", status: "dismissed" },
        { id: "daily", status: "active", reminderTime: FUTURE },
      ],
    });
    expect((await snapshot()).schedules).toMatchObject([
      { id: "daily", status: "active", snoozedUntil: null },
      { id: "sch", status: "dismissed", snoozedUntil: null },
    ]);
  });

  it("lists the tasks that the reminders created since, and keeps them", async () => {
    const fired = (id: string, item: string) =>
      own(`INSERT INTO schedule_history (id, schedule_id, fired_at, action, created_item_id)
        VALUES ('${id}', 'sch', '${new Date().toISOString()}', 'task_created', '${item}')`);
    const edit = await write("UPDATE schedules SET clone_on_fire = false");
    // Its history goes with the reminder.
    await fired("first", "sub");
    const drop = await write("DELETE FROM schedules");

    const result = await undoCalls([edit, drop]);
    // Not `clone`, which was created before.
    expect(result).toMatchObject({
      status: "undone",
      createdTasks: [{ id: "sub", title: "Sub" }],
    });
    expect((await snapshot()).items).toHaveLength(3);

    // And one that is still in the history.
    const again = await write("UPDATE schedules SET clone_on_fire = false");
    await fired("second", "clone");
    expect(await undoCalls([again])).toMatchObject({
      status: "undone",
      createdTasks: [{ id: "clone", title: "Clone" }],
    });
  });
});

describe("agentWrite", () => {
  it("records nothing of the owner's writes on the same connection", async () => {
    await own("UPDATE items SET title = 'before'");
    await write("UPDATE items SET title = 'agent' WHERE id = 'sub'");
    await own("UPDATE items SET title = 'after'");
    await own("DELETE FROM items");

    const changes = await db.select().from(agentChanges);
    expect(changes).toMatchObject([
      {
        tableName: "items",
        operation: "update",
        rowKey: { id: "sub" },
        oldValues: { title: "before" },
        newValues: { title: "agent" },
      },
    ]);
    const [{ size }] = await db.select().from(agentCalls);
    expect(size).toBeGreaterThan(150);
  });

  it("rolls back what it cannot record", async () => {
    const before = await snapshot();
    await expect(
      write(
        "DO $$ BEGIN PERFORM set_config('app.agent_call', '', true); DELETE FROM items; END $$",
      ),
    ).rejects.toThrow("not recorded");
    for (const table of [
      "tags",
      "items",
      "item_tags",
      "item_metadata",
      "schedules",
      "schedule_history",
    ]) {
      await expect(write(`TRUNCATE ${table} CASCADE`)).rejects.toMatchObject({
        cause: { message: expect.stringContaining("cannot truncate") },
      });
    }
    expect(await snapshot()).toEqual(before);
    await own("TRUNCATE item_tags");
  });

  it("rolls back a write over a limit", async () => {
    await db.insert(items).values(
      Array.from({ length: 51 }, (_, i) => ({
        id: `many-${i}`,
        type: "task",
        title: "t",
        userId: "1",
        dateCreated: STAMP,
        dateUpdated: STAMP,
      })),
    );
    const before = await snapshot();
    await expect(
      write("DELETE FROM items WHERE id LIKE 'many-%'"),
    ).rejects.toThrow("Too many deletions");
    await expect(
      write(`INSERT INTO schedules (id, item_id, reminder_time, rrule, date_created, date_updated)
        SELECT id, id, '${FUTURE}', 'FREQ=DAILY', '${STAMP}', '${STAMP}' FROM items WHERE id LIKE 'many-%'`),
    ).rejects.toThrow("Too many repeating reminders");
    expect(await snapshot()).toEqual(before);
    expect(await db.select().from(agentCalls)).toEqual([]);

    for (let i = 0; i < 60; i++) await write("SELECT 1");
    await expect(write("SELECT 1")).rejects.toThrow("60 a minute");
  });
});
