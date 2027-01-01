// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { describe, expect, it } from "vitest";
import snapshot from "../../drizzle/meta/0015_snapshot.json";
import journal from "../../drizzle/meta/_journal.json";

// Already released with timestamps older than their predecessor. Repaired by
// 0008; do not add to this list, fix the new entry's `when` instead.
const OUT_OF_ORDER = ["0005_moaning_mathemanic", "0007_clumsy_johnny_storm"];

const migrations = readMigrationFiles({ migrationsFolder: "drizzle" });
const total = migrations.length;
const repair = journal.entries.findIndex(
  (entry) => entry.tag === "0008_repair_skipped_migrations",
);

/**
 * Deploys successive releases, each shipping the first `count` migrations,
 * using drizzle's rule: apply only what is newer than the latest applied.
 */
async function deploy(releases: number[], db = new PGlite(), latest = 0) {
  for (const count of releases) {
    const pending = migrations
      .slice(0, count)
      .filter((migration) => migration.folderMillis > latest);
    await db.transaction(async (tx) => {
      for (const migration of pending) {
        for (const statement of migration.sql) await tx.exec(statement);
      }
    });
    latest = Math.max(latest, ...pending.map((m) => m.folderMillis));
  }
  return { db, latest };
}

async function repairedObjects(db: PGlite) {
  const foreignKeys = await db.query<{ name: string; definition: string }>(
    // 0015 makes the key deferrable, which is no part of the repair.
    `SELECT conname AS name,
       replace(pg_get_constraintdef(oid), ' DEFERRABLE', '') AS definition
     FROM pg_constraint WHERE conrelid = 'items'::regclass AND contype = 'f'`,
  );
  const indexes = await db.query<{ indexname: string }>(
    `SELECT indexname FROM pg_indexes
     WHERE indexname = 'push_subscriptions_endpoint_unique'`,
  );
  return { foreignKeys: foreignKeys.rows, endpointIndex: indexes.rows.length };
}

const REPAIRED = {
  foreignKeys: [
    {
      name: "items_parent_item_id_items_id_fk",
      definition:
        "FOREIGN KEY (parent_item_id) REFERENCES items(id) ON DELETE CASCADE",
    },
  ],
  endpointIndex: 1,
};

describe("migration journal", () => {
  it("has strictly increasing timestamps", () => {
    let latest = 0;
    const outOfOrder = journal.entries.filter((entry) => {
      const late = entry.when <= latest;
      latest = Math.max(latest, entry.when);
      return late;
    });

    expect(outOfOrder.map((entry) => entry.tag)).toEqual(OUT_OF_ORDER);
  });
});

describe("0004 unified items", () => {
  it("keeps every task, note, tag link and keyword", async () => {
    const before = await deploy([
      journal.entries.findIndex((entry) => entry.tag === "0004_unified_items"),
    ]);
    const at = (day: number) => `2026-01-0${day}T10:00:00.000Z`;
    await before.db.exec(`
      INSERT INTO tasks (id, title, notes, date_created, date_completed, start_date, user_id, parent_task_id, sort_order)
      VALUES ('open', 'Open', 'Details', '${at(1)}', NULL, '2026-01-05', '1', NULL, 'a0'),
             ('done', 'Done', NULL, '${at(1)}', '${at(3)}', NULL, '1', NULL, 'a1'),
             ('child', 'Child', NULL, '${at(2)}', NULL, NULL, '1', 'open', 'a2');
      INSERT INTO notes (id, content, title, date, sort_order, user_id, date_created, date_updated)
      VALUES ('titled', 'Body', 'Title', '2026-01-05', 0, '1', '${at(1)}', '${at(2)}'),
             ('untitled', 'Body 2', NULL, NULL, 1, '1', '${at(1)}', '${at(1)}');
      INSERT INTO tags (id, name, description, color, user_id, date_created, updated_at)
      VALUES ('work', 'Work', 'About work', 'red', '1', '${at(1)}', '${at(1)}'),
             ('home', 'Home', NULL, NULL, '1', '${at(1)}', '${at(1)}');
      INSERT INTO task_tags VALUES ('open', 'work'), ('open', 'home'), ('child', 'home');
      INSERT INTO note_tags VALUES ('titled', 'work');
      INSERT INTO note_metadata (note_id, keywords) VALUES ('titled', 'garden, heat');
    `);

    const { db } = await deploy([total], before.db, before.latest);
    const rows = async (sql: string) => (await db.query(sql)).rows;
    const item = (values: object) => ({
      content: null,
      date: null,
      date_completed: null,
      parent_item_id: null,
      user_id: "1",
      date_created: at(1),
      ...values,
    });

    expect(
      await rows(
        `SELECT id, type, title, content, date, date_completed, parent_item_id,
           user_id, date_created, date_updated FROM items ORDER BY id`,
      ),
    ).toEqual([
      item({
        id: "child",
        type: "task",
        title: "Child",
        parent_item_id: "open",
        date_created: at(2),
        date_updated: at(2),
      }),
      item({
        id: "done",
        type: "task",
        title: "Done",
        date_completed: at(3),
        date_updated: at(3),
      }),
      item({
        id: "open",
        type: "task",
        title: "Open",
        content: "Details",
        date: "2026-01-05",
        date_updated: at(1),
      }),
      item({
        id: "titled",
        type: "note",
        title: "Title",
        content: "Body",
        date: "2026-01-05",
        date_updated: at(2),
      }),
      item({
        id: "untitled",
        type: "note",
        title: "Untitled",
        content: "Body 2",
        date_updated: at(1),
      }),
    ]);
    expect(
      await rows("SELECT item_id, tag_id FROM item_tags ORDER BY item_id, tag_id"),
    ).toEqual([
      { item_id: "child", tag_id: "home" },
      { item_id: "open", tag_id: "home" },
      { item_id: "open", tag_id: "work" },
      { item_id: "titled", tag_id: "work" },
    ]);
    expect(await rows("SELECT item_id, keywords FROM item_metadata")).toEqual([
      { item_id: "titled", keywords: "garden, heat" },
    ]);
    expect(
      await rows("SELECT id, name, description, color FROM tags ORDER BY id"),
    ).toEqual([
      { id: "home", name: "Home", description: null, color: null },
      { id: "work", name: "Work", description: "About work", color: "red" },
    ]);
  });
});

describe("0008 repair", () => {
  it.each([
    ["a fresh database", [], false],
    ["a fully migrated database", [repair], false],
    ["a database that skipped 0005", [5, repair], true],
    ["a database that skipped 0007", [7, repair], true],
    ["a database that skipped both", [5, 7, repair], true],
  ])("leaves %s correct", async (_name, history, broken) => {
    const before = await deploy(history);
    if (history.length) {
      const objects = await repairedObjects(before.db);
      if (broken) expect(objects).not.toEqual(REPAIRED);
      else expect(objects).toEqual(REPAIRED);
    }

    const { db } = await deploy([total], before.db, before.latest);

    expect(await repairedObjects(db)).toEqual(REPAIRED);
  });

  it("cleans up orphans and duplicate subscriptions, and can run twice", async () => {
    const { db } = await deploy([5, 7, repair]);
    await db.exec(`
      ALTER TABLE items DROP CONSTRAINT items_parent_item_id_fkey;
      INSERT INTO items (id, type, title, parent_item_id, user_id, date_created, date_updated)
      VALUES ('parent', 'task', 't', NULL, '1', 'd', 'd'),
             ('child', 'task', 't', 'parent', '1', 'd', 'd'),
             ('orphan', 'task', 't', 'gone', '1', 'd', 'd');
      INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, date_created)
      VALUES ('old', '1', 'e', 'k', 'a', '2026-01-01'),
             ('new', '1', 'e', 'k', 'a', '2026-02-01'),
             ('other', '1', 'f', 'k', 'a', '2026-01-01'),
             ('tie-a', '1', 'g', 'k', 'a', '2026-01-01'),
             ('tie-b', '1', 'g', 'k', 'a', '2026-01-01');
    `);

    const parents = () =>
      db.query("SELECT id, parent_item_id FROM items ORDER BY id");
    const subscriptions = () =>
      db.query("SELECT id FROM push_subscriptions ORDER BY id");

    for (let run = 0; run < 2; run++) {
      for (const statement of migrations[repair].sql) await db.exec(statement);
    }

    expect((await parents()).rows).toEqual([
      { id: "child", parent_item_id: "parent" },
      { id: "orphan", parent_item_id: null },
      { id: "parent", parent_item_id: null },
    ]);
    expect((await subscriptions()).rows).toEqual([
      { id: "new" },
      { id: "other" },
      { id: "tie-b" },
    ]);
    expect(await repairedObjects(db)).toEqual(REPAIRED);

    await db.exec("DELETE FROM items WHERE id = 'parent'");
    expect((await parents()).rows).toEqual([
      { id: "orphan", parent_item_id: null },
    ]);
  });
});

describe("0009 schedule anchor", () => {
  it("backfills anchor_time on existing rows and leaves the zone unset", async () => {
    const before = await deploy([
      journal.entries.findIndex(
        (entry) => entry.tag === "0009_schedule_anchor_and_time_zone",
      ),
    ]);
    await before.db.exec(`
      INSERT INTO items (id, type, title, user_id, date_created, date_updated)
      VALUES ('itm', 'task', 't', '1', 'd', 'd');
      INSERT INTO schedules (id, item_id, reminder_time, rrule, status, date_created, date_updated)
      VALUES ('once', 'itm', '2026-01-05T09:00:00.000Z', NULL, 'dismissed', 'd', 'd'),
             ('daily', 'itm', '2026-02-05T17:30:00.000Z', 'RRULE:FREQ=DAILY', 'active', 'd', 'd');
    `);

    const { db } = await deploy([total], before.db, before.latest);

    const { rows } = await db.query(
      "SELECT id, anchor_time, time_zone FROM schedules ORDER BY id",
    );
    expect(rows).toEqual([
      {
        id: "daily",
        anchor_time: "2026-02-05T17:30:00.000Z",
        time_zone: null,
      },
      { id: "once", anchor_time: "2026-01-05T09:00:00.000Z", time_zone: null },
    ]);
  });
});

describe("0011 indexes, checks and sort keys", () => {
  const previous = journal.entries.findIndex(
    (entry) => entry.tag === "0011_indexes_checks_and_sort_keys",
  );
  const STAMP = "2026-01-01T00:00:00.000Z";

  /** Migrates a database that held `setup` under the previous release. */
  async function upgrade(setup: string) {
    const before = await deploy([previous]);
    await before.db.exec(setup);
    const { db } = await deploy([total], before.db, before.latest);
    return db;
  }

  const insertItems = (rows: string) =>
    `INSERT INTO items (id, type, date, date_completed, sort_order, user_id, title, date_created, date_updated)
     SELECT v.*, '1', 't', '${STAMP}', '${STAMP}' FROM (VALUES ${rows}) AS v;`;

  const sortKeys = async (db: PGlite) =>
    (
      await db.query<{ id: string; sort_order: string }>(
        "SELECT id, sort_order FROM items ORDER BY sort_order, id",
      )
    ).rows;

  it("names constraints and indexes as the snapshot does", async () => {
    const db = await upgrade("");
    const { rows } = await db.query<{ name: string }>(
      `SELECT conname AS name FROM pg_constraint
       WHERE contype IN ('f', 'c') AND conrelid <> 0
         AND connamespace = 'public'::regnamespace
       UNION ALL
       SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public' AND indexname NOT LIKE '%\\_pkey'`,
    );
    const expected = Object.values(snapshot.tables).flatMap((table) => [
      ...Object.keys(table.foreignKeys),
      ...Object.keys(table.checkConstraints),
      ...Object.keys(table.indexes),
      ...Object.keys(table.compositePrimaryKeys),
    ]);

    expect(rows.map((row) => row.name).sort()).toEqual(expected.sort());
  });

  it("repairs values the checks reject, so the rows stay editable", async () => {
    const db = await upgrade(`
      ${insertItems(`
        ('good', 'task', '2026-01-05', '${STAMP}', 'a0'),
        ('type', 'todo', NULL, NULL, 'a0'),
        ('datetime', 'task', '2026-01-05T23:00:00Z', NULL, 'a0'),
        ('garbage', 'task', 'soon', 'yes', 'a0'),
        ('empty', 'task', '', '2026-01-05 10:00+02', 'a0'),
        ('endless', 'task', 'infinity', 'infinity', 'a0')`)}
      INSERT INTO schedules (id, item_id, reminder_time, anchor_time, snoozed_until, status, date_created, date_updated)
      VALUES ('garbage', 'good', 'later', 'later', NULL, 'active', 'd', 'd'),
             ('offset', 'good', '2026-01-05T09:00:00+01:00', '2026-01-05', '', 'snoozed', 'd', 'd'),
             ('status', 'good', '${STAMP}', NULL, NULL, 'paused', 'd', 'd');
    `);

    const { rows: itemRows } = await db.query(
      "SELECT id, type, date, date_completed FROM items ORDER BY id",
    );
    expect(itemRows).toEqual([
      {
        id: "datetime",
        type: "task",
        date: "2026-01-05",
        date_completed: null,
      },
      {
        id: "empty",
        type: "task",
        date: null,
        date_completed: "2026-01-05T08:00:00.000Z",
      },
      { id: "endless", type: "task", date: null, date_completed: STAMP },
      { id: "garbage", type: "task", date: null, date_completed: STAMP },
      { id: "good", type: "task", date: "2026-01-05", date_completed: STAMP },
      { id: "type", type: "note", date: null, date_completed: null },
    ]);
    const { rows: scheduleRows } = await db.query(
      "SELECT id, reminder_time, anchor_time, snoozed_until, status FROM schedules ORDER BY id",
    );
    expect(scheduleRows).toEqual([
      {
        id: "garbage",
        reminder_time: "1970-01-01T00:00:00.000Z",
        anchor_time: null,
        snoozed_until: null,
        status: "dismissed",
      },
      {
        id: "offset",
        reminder_time: "2026-01-05T08:00:00.000Z",
        anchor_time: "2026-01-05T00:00:00.000Z",
        snoozed_until: null,
        status: "active",
      },
      {
        id: "status",
        reminder_time: STAMP,
        anchor_time: null,
        snoozed_until: null,
        status: "dismissed",
      },
    ]);

    await db.exec(
      "UPDATE items SET title = 'x'; UPDATE schedules SET date_updated = 'x'",
    );
    await expect(
      db.exec("UPDATE items SET date = 'soon' WHERE id = 'good'"),
    ).rejects.toThrow("items_date_check");
  });

  it("keeps the instant of legacy timestamps written in other formats", async () => {
    // [stored, expected]; a value without a zone was written by a UTC server.
    const cases = [
      ["2026-01-05T09:30:00Z", "2026-01-05T09:30:00Z"],
      ["2026-01-05T09:30:00.123456Z", "2026-01-05T09:30:00.123456Z"],
      ["2026-01-05T11:30:00.123+02:00", "2026-01-05T09:30:00.123Z"],
      ["2026-01-05T04:30:00-0500", "2026-01-05T09:30:00.000Z"],
      ["2026-01-05 09:30:00.123+00", "2026-01-05T09:30:00.123Z"],
      ["2026-01-05 09:30:00", "2026-01-05T09:30:00.000Z"],
      ["2026-01-05T09:30", "2026-01-05T09:30:00.000Z"],
      ["Mon, 05 Jan 2026 09:30:00 GMT", "2026-01-05T09:30:00.000Z"],
    ];
    const db = await upgrade(`
      SET TimeZone = 'America/New_York';
      ${insertItems(
        cases
          .map(
            ([stored], i) =>
              `('${i}', 'task', '2026-01-05T00:30:00+02:00', '${stored}', 'a0')`,
          )
          .join(),
      )}
      INSERT INTO schedules (id, item_id, reminder_time, snoozed_until, status, date_created, date_updated)
      SELECT id, id, date_completed, date_completed, 'snoozed', 'd', 'd' FROM items;
    `);

    const { rows } = await db.query(
      `SELECT i.date, i.date_completed, s.reminder_time, s.snoozed_until, s.status
       FROM items i JOIN schedules s ON s.item_id = i.id ORDER BY i.id`,
    );
    expect(rows).toEqual(
      cases.map(([, expected]) => ({
        date: "2026-01-05",
        date_completed: expected,
        reminder_time: expected,
        snoozed_until: expected,
        status: "snoozed",
      })),
    );
  });

  it("leaves every shape of valid key unchanged", async () => {
    const keys = [
      ...generateNKeysBetween(null, "a0", 70), // Z.. and Y.. heads
      ...generateNKeysBetween("a0", "a1", 20), // fractions
      ...generateNKeysBetween("az", null, 5), // b.. heads
      "a0",
      "a0",
    ];
    const db = await upgrade(`
      ${insertItems(keys.map((key, i) => `('${i}', 'task', NULL, NULL, '${key}')`).join())}
      INSERT INTO items (id, type, title, sort_order, user_id, date_created, date_updated)
      VALUES ('other', 'task', 't', '0', '2', '${STAMP}', '${STAMP}');
    `);

    const { rows } = await db.query<{ sort_order: string }>(
      "SELECT sort_order FROM items WHERE user_id = '1' ORDER BY id::int",
    );
    expect(rows.map((row) => row.sort_order)).toEqual(keys);
  });

  it("renumbers a list with invalid keys in its current order", async () => {
    const db = await upgrade(
      insertItems(`
        ('n10', 'task', NULL, NULL, '100'),
        ('n9', 'task', NULL, NULL, '62'),
        ('upper', 'task', NULL, NULL, 'aB'),
        ('lower', 'task', NULL, NULL, 'aa'),
        ('zero', 'task', NULL, NULL, 'a10'),
        ('short', 'task', NULL, NULL, 'b1'),
        ('blank', 'task', NULL, NULL, ''),
        ('note', 'note', NULL, NULL, 'Zz'),
        ('note2', 'note', NULL, NULL, 'a0V')`),
    );

    const rows = await sortKeys(db);
    const tasks = rows.filter((row) => !row.id.startsWith("note"));
    expect(tasks.map((row) => row.id)).toEqual([
      "n9",
      "n10",
      "blank",
      "zero",
      "upper",
      "lower",
      "short",
    ]);
    expect(tasks.map((row) => row.sort_order)).toEqual(
      generateNKeysBetween(null, null, 7),
    );
    // Valid lists are left alone.
    expect(rows.filter((row) => row.id.startsWith("note"))).toEqual([
      { id: "note", sort_order: "Zz" },
      { id: "note2", sort_order: "a0V" },
    ]);
  });

  it("numbers long lists with the library's sequence", async () => {
    const db = await upgrade(`
      INSERT INTO items (id, type, title, sort_order, user_id, date_created, date_updated)
      SELECT lpad(n::text, 5, '0'), 'note', 't', '0', '1', '${STAMP}', '${STAMP}'
      FROM generate_series(1, 4000) AS n
    `);

    const keys = (await sortKeys(db)).map((row) => row.sort_order);
    expect(keys).toEqual(generateNKeysBetween(null, null, 4000));
    const { rows } = await db.query<{ max: string }>(
      "SELECT MAX(sort_order) AS max FROM items",
    );
    expect(generateKeyBetween(rows[0].max, null) > keys[3999]).toBe(true);
  });

  it("renames duplicate tags and keeps them linked", async () => {
    const db = await upgrade(`
      ${insertItems("('itm', 'task', NULL, NULL, 'a0')")}
      INSERT INTO tags (id, name, user_id, date_created, updated_at)
      VALUES ('a', 'work', '1', '2026-01-01', 'd'),
             ('b', 'work', '1', '2026-01-02', 'd'),
             ('c', 'work', '1', '2026-01-03', 'd'),
             ('d', 'work (2)', '1', '2026-01-04', 'd'),
             ('e', 'work', '2', '2026-01-05', 'd'),
             ('f', repeat('x', 100000), '1', '2026-01-06', 'd');
      INSERT INTO item_tags VALUES ('itm', 'b');
    `);

    const { rows } = await db.query(
      "SELECT id, name FROM tags WHERE id <> 'f' ORDER BY id",
    );
    expect(rows).toEqual([
      { id: "a", name: "work" },
      { id: "b", name: "work (3)" },
      { id: "c", name: "work (4)" },
      { id: "d", name: "work (2)" },
      { id: "e", name: "work" },
    ]);
    expect(
      (await db.query("SELECT item_id, tag_id FROM item_tags")).rows,
    ).toEqual([
      { item_id: "itm", tag_id: "b" },
    ]);
  });
});

describe("0015 agent journal", () => {
  it("leaves existing rows unchanged, and records nothing", async () => {
    const before = await deploy([
      journal.entries.findIndex((entry) => entry.tag === "0015_agent_journal"),
    ]);
    await before.db.exec(`
      INSERT INTO items (id, type, title, parent_item_id, user_id, date_created, date_updated)
      VALUES ('parent', 'task', 't', NULL, '1', 'd', 'd'),
             ('child', 'task', 't', 'parent', '1', 'd', 'd');
      INSERT INTO tags (id, name, user_id, date_created, updated_at)
      VALUES ('tag', 'work', '1', 'd', 'd');
      INSERT INTO item_tags VALUES ('parent', 'tag');
      INSERT INTO item_metadata (item_id, keywords) VALUES ('parent', 'k');
      INSERT INTO schedules (id, item_id, reminder_time, date_created, date_updated)
      VALUES ('sch', 'parent', '2026-01-05T09:00:00.000Z', 'd', 'd');
      INSERT INTO schedule_history (id, schedule_id, fired_at, action, created_item_id)
      VALUES ('shx', 'sch', 'd', 'task_created', 'child');
    `);
    const rows = async (db: PGlite) => {
      const tables: Record<string, unknown[]> = {};
      for (const table of [
        "items",
        "tags",
        "item_tags",
        "item_metadata",
        "schedules",
        "schedule_history",
      ]) {
        // `xmin` changes if a row is written, even with the same values.
        tables[table] = (
          await db.query(`SELECT xmin::text, * FROM ${table} ORDER BY 2, 3`)
        ).rows;
      }
      return tables;
    };
    const stored = await rows(before.db);

    const { db } = await deploy([total], before.db, before.latest);

    expect(await rows(db)).toEqual(stored);
    for (const table of ["agent_calls", "agent_changes"]) {
      expect((await db.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
    }
  });
});
