import { describe, expect, it } from "vitest";
import { isoDate, isoDatetime } from "~/utils/validation";
import { buildRRule } from "./recurrence";
import type { RecurrencePattern } from "./types";
import { rruleString } from "./validation";

const valid = (schema: { safeParse(v: unknown): { success: boolean } }) => {
  return (value: string) => schema.safeParse(value).success;
};

describe("rruleString", () => {
  it.each<RecurrencePattern>([
    { freq: "daily", interval: 1 },
    { freq: "weekly", interval: 2, byDay: ["MO", "SU"] },
    { freq: "monthly", interval: 365, count: 3 },
    { freq: "yearly", interval: 1, until: "2030-01-01T00:00:00.000Z" },
  ])("accepts what the picker builds: %j", (pattern) => {
    expect(valid(rruleString)(buildRRule(pattern))).toBe(true);
  });

  it.each([
    "",
    "nonsense",
    "RRULE:INTERVAL=1",
    "RRULE:FREQ=HOURLY",
    "RRULE:FREQ=SECONDLY;INTERVAL=1",
    "RRULE:FREQ=DAILY;INTERVAL=0",
    "RRULE:FREQ=DAILY;INTERVAL=-1",
    "RRULE:FREQ=DAILY;INTERVAL=x",
    "RRULE:FREQ=WEEKLY;BYDAY=XX",
    "RRULE:FREQ=DAILY;COUNT=x",
    "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30",
    "DTSTART:20260101T000000Z\nRRULE:FREQ=DAILY",
  ])("rejects %j", (rule) => {
    expect(valid(rruleString)(rule)).toBe(false);
  });
});

describe("dates", () => {
  it("accepts only real calendar dates", () => {
    expect(
      ["2026-02-28", "2028-02-29", "2026-02-29", "2026-13-01", "x"].map(
        valid(isoDate),
      ),
    ).toEqual([true, true, false, false, false]);
  });

  it("accepts UTC datetimes and stores them in one format", () => {
    expect(isoDatetime.parse("2026-01-05T09:00:00Z")).toBe(
      "2026-01-05T09:00:00.000Z",
    );
    expect(
      ["Jan 5 2026", "2026-01-05", "2026-02-30T00:00:00.000Z"].map(
        valid(isoDatetime),
      ),
    ).toEqual([false, false, false]);
  });
});
