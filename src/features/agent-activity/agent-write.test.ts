// @vitest-environment node
import { sql } from "drizzle-orm";
import { agentCalls, agentChanges, items } from "~/db/schema";
import { sendPushNotification } from "~/features/schedules/push";
import { db, resetDb } from "~/tests/server-harness";
import { agentWrite } from "./agent-write";
import { cleanUpHistory, OWNER } from "./history";
import { undoCalls } from "./undo";

vi.mock("~/db", () => import("~/tests/server-harness"));
vi.mock("~/features/schedules/push", () => ({
  sendPushNotification: vi.fn(async () => ({ ok: true })),
}));

const STAMP = "2026-01-01T00:00:00.000Z";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FULL = 500 * 1024 * 1024;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const write = (statement: string) =>
  agentWrite({ tool: "test", actor: "token.access" }, (tx) =>
    tx.execute(sql.raw(statement)),
  );

/**
 * Rows only, with nothing in memory: what an app that has just restarted finds.
 */
const seedCalls = (
  count: number,
  age: number,
  { actor = "token.access", size = 0 } = {},
) =>
  db.insert(agentCalls).values(
    Array.from({ length: count }, (_, i) => ({
      id: `seed-${age}-${actor}-${i}`,
      userId: "1",
      tool: "test",
      actor,
      date: ago(age),
      size,
    })),
  );

const addItems = (count: number) =>
  db.insert(items).values(
    Array.from({ length: count }, (_, i) => ({
      id: `i${i}`,
      type: "task",
      title: "t",
      userId: "1",
      dateCreated: STAMP,
      dateUpdated: STAMP,
    })),
  );

const remove = (from: number, count: number) =>
  write(
    `DELETE FROM items WHERE id IN (SELECT 'i' || n FROM generate_series(${from}, ${from + count - 1}) AS n)`,
  );

const titles = async () =>
  (await db.select({ title: items.title }).from(items)).map((i) => i.title);

beforeEach(async () => {
  await resetDb();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("limits, counted from the tables", () => {
  it("allows 60 calls a minute", async () => {
    await seedCalls(59, MINUTE / 2);
    await write("SELECT 1");
    await expect(write("SELECT 1")).rejects.toThrow("60 a minute");
  });

  it("allows 1,000 calls a day, without undos", async () => {
    await seedCalls(999, 2 * HOUR);
    await seedCalls(5, 2 * HOUR, { actor: OWNER });
    await seedCalls(5, DAY + MINUTE);
    await write("SELECT 1");
    await expect(write("SELECT 1")).rejects.toThrow("1000 a day");
  });

  it("stops a write that fills the history", async () => {
    await addItems(1);
    await seedCalls(1, DAY, { size: FULL - 1 });
    await expect(write("UPDATE items SET title = 'x'")).rejects.toThrow("full");
    expect(await titles()).toEqual(["t"]);
  });

  it("does not start a write while the history is full", async () => {
    // Undos take space too.
    await seedCalls(1, DAY, { actor: OWNER, size: FULL });
    const tool = vi.fn(async () => {});
    await expect(
      agentWrite({ tool: "test", actor: "token.access" }, tool),
    ).rejects.toThrow("full");
    expect(tool).not.toHaveBeenCalled();
  });

  it("allows 50 deletions an hour, over several calls", async () => {
    await addItems(52);
    await remove(0, 49);
    await remove(49, 1);
    await expect(remove(50, 1)).rejects.toThrow("Too many deletions");
    expect(await titles()).toHaveLength(2);

    // An hour later they no longer count.
    await db.update(agentCalls).set({ date: ago(HOUR + MINUTE) });
    await remove(50, 1);
  });

  it("does not count the deletions of an undo", async () => {
    const { callId } = await write(
      `INSERT INTO items (id, type, title, user_id, date_created, date_updated)
       SELECT 'new' || n, 'task', 't', '1', '${STAMP}', '${STAMP}'
       FROM generate_series(1, 51) AS n`,
    );
    expect((await undoCalls([callId])).status).toBe("undone");
    await addItems(1);
    await remove(0, 1);
  });
});

describe("clean-up", () => {
  const seed = async () => {
    await seedCalls(1, 30 * DAY + MINUTE);
    await seedCalls(1, 30 * DAY - MINUTE);
    const calls = await db.select().from(agentCalls);
    await db.insert(agentChanges).values(
      calls.map(({ id }) => ({
        callId: id,
        tableName: "items",
        operation: "insert",
        rowKey: { id },
      })),
    );
  };
  const kept = async () => ({
    calls: (await db.select().from(agentCalls)).map((c) => c.date),
    changes: await db.select().from(agentChanges),
  });

  it.each([
    ["at start-up", () => cleanUpHistory()],
    ["with an agent write", () => write("SELECT 1")],
  ])("forgets calls after 30 days, %s", async (_name, run) => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    await seed();
    const [old, recent] = (await kept()).calls.sort();

    await run();

    const after = await kept();
    expect(after.calls).not.toContain(old);
    expect(after.calls).toContain(recent);
    expect(after.changes).toHaveLength(1);
  });
});

it("tells the owner of a limit once an hour", async () => {
  // Later than any notice of the tests above.
  const start = Date.now() + DAY;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.mocked(sendPushNotification).mockClear();
  const hit = async (at: number) => {
    vi.setSystemTime(at);
    await db.delete(agentCalls);
    await seedCalls(60, 1000);
    await expect(write("SELECT 1")).rejects.toThrow("60 a minute");
  };

  await hit(start);
  await hit(start + HOUR - 1000);
  expect(sendPushNotification).toHaveBeenCalledTimes(1);
  expect(sendPushNotification).toHaveBeenCalledWith("1", {
    title: "An agent reached a limit",
    body: "Its last change was not saved.",
    url: "/agents",
    tag: "agent-limit",
  });

  await hit(start + HOUR + 1000);
  expect(sendPushNotification).toHaveBeenCalledTimes(2);
});

it("does not write what the journal cannot take", async () => {
  await addItems(1);
  await db.execute(
    sql`ALTER TABLE agent_changes ADD CONSTRAINT broken CHECK (false)`,
  );
  try {
    await expect(write("UPDATE items SET title = 'x'")).rejects.toMatchObject({
      cause: { message: expect.stringContaining("broken") },
    });
    expect(await titles()).toEqual(["t"]);
    expect(await db.select().from(agentCalls)).toEqual([]);
  } finally {
    await db.execute(sql`ALTER TABLE agent_changes DROP CONSTRAINT broken`);
  }
});
