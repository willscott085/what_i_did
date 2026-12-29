// @vitest-environment node
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import webpush from "web-push";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  items,
  notificationDeliveries,
  pushSubscriptions,
  scheduleHistory,
  schedules,
} from "~/db/schema";
import { db, loadServerFns, resetDb } from "~/tests/server-harness";
import { sendPendingDeliveries } from "./deliveries";
import { fireScheduleImpl } from "./fire-impl";
import { runTick } from "./scheduler";
import type * as Server from "./server";

vi.hoisted(() => {
  process.env.VAPID_PUBLIC_KEY = "public";
  process.env.VAPID_PRIVATE_KEY = "private";
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
});
vi.mock("~/db", () => import("~/tests/server-harness"));
vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() },
}));

const { updateSchedule } = await loadServerFns<typeof Server>(
  "~/features/schedules/server",
);

const send = vi.mocked(webpush.sendNotification);
const START = "2026-03-02T14:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(START) + ms).toISOString();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const accepted = { statusCode: 201, body: "", headers: {} };
const rejected = (statusCode: number) =>
  Object.assign(new Error("rejected"), { statusCode });
const sentPayloads = () =>
  send.mock.calls.map(([, body]) => JSON.parse(body as string));

async function insertSchedule(
  id = "sch",
  values: Partial<typeof schedules.$inferInsert> = {},
) {
  await db.insert(items).values({
    id: `itm_${id}`,
    type: "task",
    title: `Title ${id}`,
    userId: "1",
    dateCreated: START,
    dateUpdated: START,
  });
  await db.insert(schedules).values({
    id,
    itemId: `itm_${id}`,
    reminderTime: START,
    dateCreated: START,
    dateUpdated: START,
    ...values,
  });
}

async function subscribe(endpoint: string) {
  await db.insert(pushSubscriptions).values({
    id: endpoint,
    userId: "1",
    endpoint,
    p256dh: "p",
    auth: "a",
    dateCreated: START,
  });
}

const deliveries = () => db.select().from(notificationDeliveries);
const delivery = async () => (await deliveries())[0];
const endpoints = async () =>
  (await db.select().from(pushSubscriptions)).map((s) => s.endpoint);
const written = async () => ({
  items: (await db.select().from(items)).length,
  history: (await db.select().from(scheduleHistory)).length,
  deliveries: (await deliveries()).length,
});

beforeEach(async () => {
  await resetDb();
  send.mockReset();
  send.mockResolvedValue(accepted);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(START));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("firing", () => {
  it.each([
    ["an already fired one-off", {}],
    ["an already fired recurring", { rrule: "RRULE:FREQ=DAILY" }],
  ])("does nothing for %s schedule", async (_name, values) => {
    await insertSchedule("sch", { cloneOnFire: true, ...values });
    await fireScheduleImpl("sch", "1");
    const before = await written();

    expect(await fireScheduleImpl("sch", "1")).toEqual({
      fired: false,
      createdItemId: null,
    });
    expect(await written()).toEqual(before);
  });

  it.each([
    ["before its time", { reminderTime: at(MINUTE) }],
    ["while snoozed", { status: "snoozed", snoozedUntil: at(MINUTE) }],
  ])("does nothing %s", async (_name, values) => {
    await insertSchedule("sch", { cloneOnFire: true, ...values });
    const [before] = await db.select().from(schedules);

    expect((await fireScheduleImpl("sch", "1")).fired).toBe(false);
    expect(await written()).toEqual({ items: 1, history: 0, deliveries: 0 });
    expect(await db.select().from(schedules)).toEqual([before]);
  });

  it("leaves nothing half-written when it fails part way", async () => {
    await insertSchedule("sch", { cloneOnFire: true });
    // Fails the last statement, after the clone, history and delivery.
    await db.execute(sql`
      CREATE FUNCTION fail_fire() RETURNS trigger LANGUAGE plpgsql
      AS 'BEGIN RAISE EXCEPTION ''crash''; END'
    `);
    await db.execute(sql`
      CREATE TRIGGER fail_fire BEFORE UPDATE ON schedules
      FOR EACH ROW EXECUTE FUNCTION fail_fire()
    `);

    try {
      await expect(fireScheduleImpl("sch", "1")).rejects.toThrow();
      expect(await written()).toEqual({ items: 1, history: 0, deliveries: 0 });
    } finally {
      await db.execute(sql`DROP FUNCTION fail_fire CASCADE`);
    }

    expect((await fireScheduleImpl("sch", "1")).fired).toBe(true);
    expect(await written()).toEqual({ items: 2, history: 1, deliveries: 1 });
  });
});

describe("scheduler health", () => {
  it.each([
    ["a schedule cannot fire", "schedules", "OLD.id = 'bad'"],
    [
      "a delivery cannot be claimed",
      "notification_deliveries",
      "OLD.schedule_id = 'bad'",
    ],
  ])(
    "fails the tick when %s, and still handles the rest",
    async (_name, table, row) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      await subscribe("one");
      await insertSchedule("bad");
      await insertSchedule("good");
      await db.execute(sql`
        CREATE FUNCTION fail_row() RETURNS trigger LANGUAGE plpgsql
        AS 'BEGIN RAISE EXCEPTION ''crash''; END'
      `);
      await db.execute(
        sql.raw(
          `CREATE TRIGGER fail_row BEFORE UPDATE ON ${table} FOR EACH ROW WHEN (${row}) EXECUTE FUNCTION fail_row()`,
        ),
      );

      try {
        expect(await runTick()).toBe(false);
        expect(sentPayloads().map((p) => p.tag)).toContain("reminder-good");
      } finally {
        await db.execute(sql`DROP FUNCTION fail_row CASCADE`);
        vi.mocked(console.error).mockRestore();
      }
    },
  );
});

describe("delivery", () => {
  it("retries after 1, 4, 16 and 64 minutes, then gives up", async () => {
    await subscribe("one");
    await insertSchedule();
    send.mockRejectedValue(rejected(500));
    await runTick();

    let elapsed = 0;
    for (const [attempt, minutes] of [1, 4, 16, 64].entries()) {
      expect(await delivery()).toMatchObject({
        attempts: attempt + 1,
        nextAttemptAt: at(elapsed + minutes * MINUTE),
        failedAt: null,
      });

      vi.setSystemTime(new Date(at(elapsed + minutes * MINUTE - 1)));
      await sendPendingDeliveries();
      expect(send).toHaveBeenCalledTimes(attempt + 1);

      elapsed += minutes * MINUTE;
      vi.setSystemTime(new Date(at(elapsed)));
      await sendPendingDeliveries();
      expect(send).toHaveBeenCalledTimes(attempt + 2);
    }

    expect(await delivery()).toMatchObject({
      attempts: 5,
      failedAt: at(elapsed),
      lastError: "rejected (500)",
      sentAt: null,
    });
    vi.setSystemTime(new Date(at(elapsed + DAY)));
    await sendPendingDeliveries();
    expect(send).toHaveBeenCalledTimes(5);
  });

  it.each([404, 410])(
    "drops a subscription answering %i and succeeds through another",
    async (status) => {
      await subscribe("gone");
      await subscribe("live");
      send.mockImplementation(async ({ endpoint }) => {
        if (endpoint === "gone") throw rejected(status);
        return accepted;
      });
      await insertSchedule();

      await runTick();

      expect(await endpoints()).toEqual(["live"]);
      expect(await delivery()).toMatchObject({
        sentAt: START,
        failedAt: null,
      });
    },
  );

  it("does not retry when every subscription is gone", async () => {
    await subscribe("gone");
    send.mockRejectedValue(rejected(410));
    await insertSchedule();

    await runTick();

    expect(await endpoints()).toEqual([]);
    expect(await delivery()).toMatchObject({ attempts: 1, failedAt: START });
  });

  it("does not retry for a user with no subscriptions", async () => {
    await insertSchedule();
    await runTick();
    vi.setSystemTime(new Date(at(MINUTE)));
    await runTick();

    expect(send).not.toHaveBeenCalled();
    expect(await delivery()).toMatchObject({
      attempts: 1,
      failedAt: START,
      lastError: "No push subscriptions",
    });
  });

  it("does not send a notification queued over a day ago", async () => {
    await subscribe("one");
    await insertSchedule();
    await fireScheduleImpl("sch", "1");
    vi.setSystemTime(new Date(at(DAY + 1)));

    await sendPendingDeliveries();

    expect(send).not.toHaveBeenCalled();
    expect(await delivery()).toMatchObject({
      sentAt: null,
      failedAt: at(DAY + 1),
    });
  });

  it("gives up on a stalled push after 10s, so later reminders fire", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(START));
    await subscribe("one");
    await insertSchedule();
    send.mockReturnValueOnce(new Promise(() => {}));

    const tick = runTick();
    while (send.mock.calls.length === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await vi.advanceTimersByTimeAsync(10_000);
    await tick;

    expect(await delivery()).toMatchObject({
      sentAt: null,
      failedAt: null,
      lastError: "Push request timed out",
    });

    await insertSchedule("later");
    await runTick();
    const later = (await deliveries()).find((d) => d.scheduleId === "later");
    expect(later?.sentAt).not.toBeNull();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("notifies again when a fired time is set again", async () => {
    await subscribe("one");
    await insertSchedule();
    await runTick();
    vi.setSystemTime(new Date(at(MINUTE)));

    await updateSchedule({
      data: { id: "sch", reminderTime: START },
    });
    await runTick();

    expect(send).toHaveBeenCalledTimes(2);
    expect(await deliveries()).toHaveLength(1);
    expect(await delivery()).toMatchObject({ sentAt: at(MINUTE) });
  });
});

describe("notification tag", () => {
  /** Run `public/sw.js` with no open windows and return what it showed. */
  async function show(payloads: object[]) {
    const listeners: Record<string, (event: unknown) => void> = {};
    const showNotification = vi.fn();
    const self = {
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners[type] = fn;
      },
      clients: { matchAll: async () => [] },
      registration: { showNotification },
    };
    new Function("self", "console", readFileSync("public/sw.js", "utf-8"))(
      self,
      { info: () => {} },
    );
    for (const payload of payloads) {
      let done: Promise<unknown> | undefined;
      listeners.push({
        data: { json: () => payload },
        waitUntil: (p: Promise<unknown>) => {
          done = p;
        },
      });
      await done;
    }
    return showNotification.mock.calls.map(([, options]) => options.tag);
  }

  it("gives each reminder its own tag, which the service worker uses", async () => {
    await subscribe("one");
    await insertSchedule("a");
    await insertSchedule("b");

    await runTick();

    const tags = await show(sentPayloads());
    expect(tags.sort()).toEqual(["reminder-a", "reminder-b"]);
  });

  it("still shows a payload without a tag", async () => {
    expect(await show([{ title: "Old", body: "payload" }])).toEqual([
      "whatidid-reminder",
    ]);
  });
});
