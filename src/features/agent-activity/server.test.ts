// @vitest-environment node
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentCalls, items, tags } from "~/db/schema";
import { db, loadServerFns, resetDb } from "~/tests/server-harness";
import { agentWrite } from "./agent-write";
import type * as Activity from "./server";

vi.mock("~/db", () => import("~/tests/server-harness"));

const {
  deleteAgentHistory,
  fetchAgentActivity,
  fetchAgentStatus,
  fetchUndoPreview,
  undoAgentCalls,
} = await loadServerFns<typeof Activity>("~/features/agent-activity/server");

const STAMP = "2026-01-01T00:00:00.000Z";

beforeEach(async () => {
  await resetDb();
  await db.insert(items).values({
    id: "a",
    type: "task",
    title: "Milk",
    userId: "1",
    sortOrder: "a0",
    dateCreated: STAMP,
    dateUpdated: STAMP,
  });
});

const rename = (title: string) =>
  agentWrite({ tool: "update_item", actor: "bot" }, async (tx) => {
    await tx.execute(sql`UPDATE items SET title = ${title} WHERE id = 'a'`);
  });
const title = async () => (await db.select().from(items))[0].title;
const list = () => fetchAgentActivity({ data: {} });

describe("agent activity", () => {
  it("lists calls newest first, with their changes cut short", async () => {
    await rename("Bread");
    await rename("x".repeat(1000));

    const { calls, nextBefore } = await list();

    expect(nextBefore).toBeNull();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      tool: "update_item",
      actor: "bot",
      undone: false,
      changes: [
        {
          operation: "update",
          kind: "task",
          fields: [{ column: "title", before: "Milk", after: "Bread" }],
        },
      ],
    });
    expect(calls[0].changes[0].fields[0].after).toHaveLength(300);
  });

  it("names what was deleted", async () => {
    await db.insert(tags).values({
      id: "t",
      name: "home",
      userId: "1",
      dateCreated: STAMP,
      updatedAt: STAMP,
    });
    await agentWrite({ tool: "tag", actor: "bot" }, async (tx) => {
      await tx.execute(
        sql`INSERT INTO item_tags (item_id, tag_id) VALUES ('a', 't')`,
      );
    });
    await agentWrite({ tool: "delete_item", actor: "bot" }, async (tx) => {
      await tx.execute(sql`DELETE FROM items WHERE id = 'a'`);
    });

    const { calls } = await list();

    expect(calls[1].changes).toMatchObject([
      { kind: "tag link", label: "Milk", tag: "home" },
    ]);
  });

  it("pages through older calls", async () => {
    for (let i = 0; i < 21; i++) await rename(`v${i}`);

    const first = await list();
    const second = await fetchAgentActivity({
      data: { before: first.nextBefore! },
    });

    expect(first.calls).toHaveLength(20);
    expect(second.calls).toHaveLength(1);
    expect(second.nextBefore).toBeNull();
  });

  it("undoes everything since a call, after a conflict only when forced", async () => {
    const { callId } = await rename("Bread");
    await rename("Eggs");
    const { ids } = await fetchUndoPreview({ data: { since: callId } });
    expect(ids).toHaveLength(2);
    await db.execute(sql`UPDATE items SET title = 'Mine' WHERE id = 'a'`);

    const seen = await undoAgentCalls({ data: { ids } });
    if (seen.status !== "conflict") throw new Error("Expected a conflict");
    expect(await title()).toBe("Mine");

    await undoAgentCalls({ data: { ids, force: seen.token } });
    expect(await title()).toBe("Milk");
    const { calls } = await list();
    expect(calls.map((call) => call.undone)).toEqual([false, true, true]);
  });

  it("deletes the history and keeps the items", async () => {
    await rename("Bread");
    expect((await fetchAgentStatus()).bytes).toBeGreaterThan(0);

    await expect(
      deleteAgentHistory({ data: { olderThanDays: 1 } }),
    ).resolves.toEqual({ deleted: 0 });
    await expect(
      deleteAgentHistory({ data: { olderThanDays: 0 } }),
    ).resolves.toEqual({ deleted: 1 });

    expect(await db.select().from(agentCalls)).toEqual([]);
    expect(await title()).toBe("Bread");
  });

  it("refuses invalid input", async () => {
    await expect(undoAgentCalls({ data: { ids: [] } })).rejects.toThrow();
    await expect(
      deleteAgentHistory({ data: { olderThanDays: 2 as 1 } }),
    ).rejects.toThrow();
  });
});
