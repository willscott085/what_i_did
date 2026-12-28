// @vitest-environment node
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { items, schedules } from "~/db/schema";
import { db, loadServerFns, resetDb } from "~/tests/server-harness";
import type * as Server from "./server";

vi.mock("~/db", () => import("~/tests/server-harness"));

const { updateReminderItem, fetchSchedules, fetchUpcomingSchedules } =
  await loadServerFns<typeof Server>("~/features/schedules/server");

const STAMP = "2026-01-01T00:00:00.000Z";

async function insertItem(id: string, type: string, userId = "1") {
  await db.insert(items).values({
    id,
    type,
    title: "Old title",
    content: "Old content",
    userId,
    dateCreated: STAMP,
    dateUpdated: STAMP,
  });
}

async function readItem(id: string) {
  const [row] = await db.select().from(items).where(eq(items.id, id));
  return row;
}

beforeEach(resetDb);

describe("updateReminderItem", () => {
  it.each(["event", "task", "note"])(
    "saves title and description of a %s",
    async (type) => {
      await insertItem("itm", type);

      await updateReminderItem({
        data: {
          itemId: "itm",
          title: "New title",
          content: "New content",
          userId: "1",
        },
      });

      const row = await readItem("itm");
      expect(row).toMatchObject({
        type,
        title: "New title",
        content: "New content",
      });
      expect(row.dateUpdated).not.toBe(STAMP);
    },
  );

  it("leaves the description alone when only the title is sent", async () => {
    await insertItem("itm", "task");

    await updateReminderItem({
      data: { itemId: "itm", title: "New title", userId: "1" },
    });

    expect(await readItem("itm")).toMatchObject({
      title: "New title",
      content: "Old content",
    });
  });

  it("leaves the title alone when only the description is sent", async () => {
    await insertItem("itm", "note");

    await updateReminderItem({
      data: { itemId: "itm", content: "New content", userId: "1" },
    });

    expect(await readItem("itm")).toMatchObject({
      title: "Old title",
      content: "New content",
    });
  });

  it.each(["event", "task"])(
    "clears the description of a %s",
    async (type) => {
      await insertItem("itm", type);

      await updateReminderItem({
        data: { itemId: "itm", content: null, userId: "1" },
      });

      expect((await readItem("itm")).content).toBeNull();
    },
  );

  it("does not touch another user's item", async () => {
    await insertItem("itm", "task", "2");
    const before = await readItem("itm");

    await expect(
      updateReminderItem({
        data: { itemId: "itm", title: "Hijacked", userId: "1" },
      }),
    ).rejects.toThrow("Item not found");

    expect(await readItem("itm")).toEqual(before);
  });

  it("throws when no row matches", async () => {
    await expect(
      updateReminderItem({
        data: { itemId: "missing", title: "New title", userId: "1" },
      }),
    ).rejects.toThrow("Item not found");
  });

  it.each([null, ""])(
    "rejects %j as the content of a note",
    async (content) => {
      await insertItem("itm", "note");

      await expect(
        updateReminderItem({
          data: { itemId: "itm", title: "New title", content, userId: "1" },
        }),
      ).rejects.toThrow("Note content cannot be empty");

      expect(await readItem("itm")).toMatchObject({
        title: "Old title",
        content: "Old content",
      });
    },
  );

  it.each(["event", "task"])(
    "limits the description of a %s to 1000 characters",
    async (type) => {
      await insertItem("itm", type);
      const atLimit = "a".repeat(1000);

      await updateReminderItem({
        data: { itemId: "itm", content: atLimit, userId: "1" },
      });
      await expect(
        updateReminderItem({
          data: { itemId: "itm", content: `${atLimit}a`, userId: "1" },
        }),
      ).rejects.toThrow("longer than 1000");

      expect((await readItem("itm")).content).toBe(atLimit);
    },
  );

  it("allows a note longer than 1000 characters", async () => {
    await insertItem("itm", "note");
    const long = "a".repeat(5000);

    await updateReminderItem({
      data: { itemId: "itm", content: long, userId: "1" },
    });

    expect((await readItem("itm")).content).toBe(long);
  });

  it.each(["", "a".repeat(256)])(
    "rejects an empty or oversized title (%#)",
    async (title) => {
      await insertItem("itm", "task");

      await expect(
        updateReminderItem({ data: { itemId: "itm", title, userId: "1" } }),
      ).rejects.toThrow();

      expect((await readItem("itm")).title).toBe("Old title");
    },
  );
});

describe("reminder lists", () => {
  it.each([
    ["fetchSchedules", () => fetchSchedules({ data: { userId: "1" } })],
    [
      "fetchUpcomingSchedules",
      () => fetchUpcomingSchedules({ data: { userId: "1", limit: 20 } }),
    ],
  ])("%s returns the item description", async (_name, fetchList) => {
    await insertItem("itm", "task");
    await db.insert(schedules).values({
      id: "sch",
      itemId: "itm",
      reminderTime: "2999-01-01T09:00:00.000Z",
      anchorTime: "2999-01-01T09:00:00.000Z",
      dateCreated: STAMP,
      dateUpdated: STAMP,
    });

    await expect(fetchList()).resolves.toMatchObject([
      { id: "sch", itemContent: "Old content" },
    ]);
  });
});
