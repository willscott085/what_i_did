// @vitest-environment node
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { items, schedules } from "~/db/schema";
import {
  db,
  loadServerFns,
  resetDb,
  setRequestTimeZone,
} from "~/tests/server-harness";
import { fireScheduleImpl } from "./fire-impl";
import type * as Server from "./server";

vi.mock("~/db", () => import("~/tests/server-harness"));

const {
  createSchedule,
  createEventWithSchedule,
  updateSchedule,
  updateReminderItem,
  snoozeSchedule,
  dismissSchedule,
  fillScheduleTimeZones,
} = await loadServerFns<typeof Server>("~/features/schedules/server");

const STAMP = "2026-01-01T00:00:00.000Z";
const NY = "America/New_York";
const DAILY = "RRULE:FREQ=DAILY;INTERVAL=1";
const ids = { scheduleId: "sch", userId: "1" };

async function insertItem(id: string, userId = "1") {
  await db.insert(items).values({
    id,
    type: "task",
    title: id,
    userId,
    dateCreated: STAMP,
    dateUpdated: STAMP,
  });
}

/** A daily 09:00 New York series, unless overridden. */
async function insertSchedule(
  values: Partial<typeof schedules.$inferInsert> = {},
) {
  await db.insert(schedules).values({
    id: "sch",
    itemId: "itm",
    reminderTime: "2026-03-05T14:00:00.000Z",
    anchorTime: "2026-03-01T14:00:00.000Z",
    timeZone: NY,
    rrule: DAILY,
    dateCreated: STAMP,
    dateUpdated: STAMP,
    ...values,
  });
}

async function read(id = "sch") {
  const [row] = await db.select().from(schedules).where(eq(schedules.id, id));
  return row;
}

const setNow = (now: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
};

beforeEach(async () => {
  await resetDb();
  await insertItem("itm");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("anchor and zone", () => {
  const reminderTime = "2026-05-01T13:00:00.000Z";

  it.each([
    [
      "createSchedule",
      () =>
        createSchedule({
          data: { itemId: "itm", reminderTime, userId: "1" },
        }),
    ],
    [
      "createEventWithSchedule",
      async () =>
        (
          await createEventWithSchedule({
            data: { title: "e", reminderTime, userId: "1" },
          })
        ).schedule,
    ],
  ])("%s stores both, with a null zone if unknown", async (_name, create) => {
    for (const [cookie, timeZone] of [
      [NY, NY],
      [null, null],
      ["Mars/Base", null],
    ]) {
      setRequestTimeZone(cookie);
      const { id } = await create();

      expect(await read(id)).toMatchObject({
        anchorTime: reminderTime,
        timeZone,
      });
    }
  });

  it.each([
    ["the browser's zone", "Asia/Tokyo", "Asia/Tokyo"],
    ["its own zone without a cookie", null, NY],
  ])("a new time restarts the series in %s", async (_name, cookie, zone) => {
    await insertSchedule();
    setRequestTimeZone(cookie);

    await updateSchedule({ data: { id: "sch", reminderTime, userId: "1" } });

    expect(await read()).toMatchObject({
      reminderTime,
      anchorTime: reminderTime,
      timeZone: zone,
    });
  });

  it.each([
    ["dismiss", () => dismissSchedule({ data: ids })],
    ["snooze", () => snoozeSchedule({ data: { ...ids, duration: "1h" } })],
    ["fire", () => fireScheduleImpl("sch", "1")],
    [
      "an unchanged rule",
      () =>
        updateSchedule({
          data: { id: "sch", rrule: DAILY, cloneOnFire: true, userId: "1" },
        }),
    ],
  ])("%s leaves both alone", async (_name, act) => {
    await insertSchedule();
    setRequestTimeZone("Asia/Tokyo");

    await act();

    expect(await read()).toMatchObject({
      anchorTime: "2026-03-01T14:00:00.000Z",
      timeZone: NY,
    });
  });
});

describe("recurrence", () => {
  it.each([
    [
      "a late reply after spring forward",
      { reminderTime: "2026-03-05T14:00:00.000Z" },
      "2026-03-08T20:17:00.000Z",
      "2026-03-09T13:00:00.000Z",
    ],
    [
      "a late reply after fall back",
      {
        anchorTime: "2026-10-01T13:00:00.000Z",
        reminderTime: "2026-10-30T13:00:00.000Z",
      },
      "2026-11-01T20:17:00.000Z",
      "2026-11-02T14:00:00.000Z",
    ],
  ])("keeps wall time on %s", async (_name, row, now, next) => {
    for (const act of [
      () => dismissSchedule({ data: ids }),
      () => fireScheduleImpl("sch", "1"),
    ]) {
      await db.delete(schedules);
      await insertSchedule(row);
      setNow(now);

      await act();

      expect((await read()).reminderTime).toBe(next);
    }
  });

  it.each([
    [
      "a normal occurrence",
      {
        anchorTime: "2026-01-01T14:00:00.000Z",
        reminderTime: "2026-04-15T13:00:00.000Z",
      },
      "RRULE:FREQ=WEEKLY;INTERVAL=1",
      "2026-04-15T13:00:00.000Z",
      "2026-04-22T13:00:00.000Z",
    ],
    [
      // 02:30 did not exist that day, so it was due at 03:30.
      "an occurrence DST shifted",
      {
        anchorTime: "2026-03-01T07:30:00.000Z",
        reminderTime: "2026-03-08T07:30:00.000Z",
      },
      "RRULE:FREQ=DAILY;INTERVAL=2",
      "2026-03-06T07:30:00.000Z",
      "2026-03-10T06:30:00.000Z",
    ],
  ])(
    "reanchors a rule-only edit on %s",
    async (_name, row, rrule, anchorTime, next) => {
      await insertSchedule(row);
      setRequestTimeZone("Asia/Tokyo");

      await updateSchedule({ data: { id: "sch", rrule, userId: "1" } });

      expect(await read()).toMatchObject({
        anchorTime,
        timeZone: NY,
        reminderTime: row.reminderTime,
      });

      setNow(row.reminderTime);
      await dismissSchedule({ data: ids });
      expect((await read()).reminderTime).toBe(next);
    },
  );

  it("accepts a row written without anchor_time", async () => {
    await db.execute(sql`
      INSERT INTO schedules (id, item_id, reminder_time, rrule, date_created, date_updated)
      VALUES ('sch', 'itm', '2026-03-05T14:00:00.000Z', ${DAILY}, ${STAMP}, ${STAMP})
    `);
    setNow("2026-03-08T20:00:00.000Z");

    await dismissSchedule({ data: ids });

    expect(await read()).toMatchObject({
      reminderTime: "2026-03-09T14:00:00.000Z",
      anchorTime: null,
    });
  });
});

describe("snooze", () => {
  const snoozedUntil = "2026-03-05T15:00:00.000Z";
  const update = (data: { reminderTime?: string; rrule?: string }) =>
    updateSchedule({ data: { id: "sch", userId: "1", ...data } });

  it.each([
    [
      "a new time clears",
      () => update({ reminderTime: "2026-05-01T13:00:00.000Z" }),
      { status: "active", snoozedUntil: null },
    ],
    [
      "a title edit keeps",
      async () => {
        await updateReminderItem({
          data: { itemId: "itm", title: "New", userId: "1" },
        });
        await update({ rrule: DAILY });
      },
      { status: "snoozed", snoozedUntil },
    ],
    [
      "a new rule keeps",
      () => update({ rrule: "RRULE:FREQ=WEEKLY" }),
      { status: "snoozed", snoozedUntil },
    ],
  ])("%s the snooze", async (_name, edit, expected) => {
    await insertSchedule({ status: "snoozed", snoozedUntil });

    await edit();

    expect(await read()).toMatchObject(expected);
  });

  it.each([
    [NY, "2026-03-07T23:00:00.000Z", "2026-03-08T13:00:00.000Z"],
    [
      "Pacific/Auckland",
      "2026-01-01T23:00:00.000Z",
      "2026-01-02T20:00:00.000Z",
    ],
    [null, "2026-01-01T23:00:00.000Z", "2026-01-02T09:00:00.000Z"],
  ])("until tomorrow 9am means 9am in %s", async (zone, now, expected) => {
    await insertSchedule();
    setRequestTimeZone(zone);
    setNow(now);

    await snoozeSchedule({ data: { ...ids, duration: "tomorrow9am" } });

    expect((await read()).snoozedUntil).toBe(expected);
  });

  it("firing a snoozed reminder keeps the next occurrence", async () => {
    const monday = "2026-03-02T14:00:00.000Z";
    const tuesday = "2026-03-03T14:00:00.000Z";
    await insertSchedule({ reminderTime: monday });

    setNow(monday);
    await fireScheduleImpl("sch", "1");
    await snoozeSchedule({ data: { ...ids, duration: "5m" } });
    setNow("2026-03-02T14:05:00.000Z");

    expect(await fireScheduleImpl("sch", "1")).toMatchObject({ fired: true });
    expect(await read()).toMatchObject({
      reminderTime: tuesday,
      snoozedUntil: null,
      status: "active",
    });

    setNow(tuesday);
    await fireScheduleImpl("sch", "1");
    expect((await read()).reminderTime).toBe("2026-03-04T14:00:00.000Z");
  });

  it("a one-off snoozed before it is due fires only once", async () => {
    const reminderTime = "2026-03-06T14:00:00.000Z";
    await insertSchedule({
      rrule: null,
      reminderTime,
      status: "snoozed",
      snoozedUntil,
    });

    setNow(snoozedUntil);
    expect(await fireScheduleImpl("sch", "1")).toMatchObject({ fired: true });
    expect(await read()).toMatchObject({ status: "completed" });

    setNow(reminderTime);
    expect(await fireScheduleImpl("sch", "1")).toMatchObject({ fired: false });
  });
});

it.each([
  ["Pacific/Auckland", "2026-01-02"],
  [null, "2026-01-01"],
])(
  "clone on fire dates the task in the schedule's zone (%s)",
  async (timeZone, date) => {
    await insertSchedule({
      timeZone,
      cloneOnFire: true,
      reminderTime: "2026-01-01T23:00:00.000Z",
    });
    setNow("2026-01-01T23:00:00.000Z");

    const { createdItemId } = await fireScheduleImpl("sch", "1");

    const [task] = await db
      .select()
      .from(items)
      .where(eq(items.id, createdItemId!));
    expect(task.date).toBe(date);
  },
);

it("fillScheduleTimeZones fills only this user's unset zones, once", async () => {
  await insertItem("theirs", "2");
  await insertSchedule({ id: "unset", timeZone: null });
  await insertSchedule({ id: "set" });
  await insertSchedule({ id: "other", itemId: "theirs", timeZone: null });
  const zones = async () =>
    Promise.all(
      ["unset", "set", "other"].map(async (id) => (await read(id)).timeZone),
    );
  const fill = async (cookie: string | null) => {
    setRequestTimeZone(cookie);
    await fillScheduleTimeZones({ data: { userId: "1" } });
  };

  await fill(null);
  await fill("Mars/Base");
  expect(await zones()).toEqual([null, NY, null]);

  await fill("Asia/Tokyo");
  await fill("Europe/London");
  expect(await zones()).toEqual(["Asia/Tokyo", NY, null]);
});
