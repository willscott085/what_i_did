// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it } from "vitest";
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
    `SELECT conname AS name, pg_get_constraintdef(oid) AS definition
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
