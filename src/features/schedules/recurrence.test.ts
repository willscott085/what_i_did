import { describe, it, expect } from "vitest";
import {
  buildRRule,
  getNextOccurrence,
  getOccurrences,
  describeRRule,
} from "./recurrence";

const SERIES = { anchorTime: "2025-01-01T09:00:00.000Z", timeZone: null };

describe("buildRRule", () => {
  it("builds a daily rule", () => {
    const rrule = buildRRule({ freq: "daily", interval: 1 });
    expect(rrule).toContain("FREQ=DAILY");
    expect(rrule).toContain("INTERVAL=1");
  });

  it("builds a weekly rule with specific days", () => {
    const rrule = buildRRule({
      freq: "weekly",
      interval: 1,
      byDay: ["MO", "WE", "FR"],
    });
    expect(rrule).toContain("FREQ=WEEKLY");
    expect(rrule).toContain("BYDAY");
  });

  it("builds a rule with count", () => {
    const rrule = buildRRule({ freq: "daily", interval: 1, count: 5 });
    expect(rrule).toContain("COUNT=5");
  });

  it("builds a rule with until date", () => {
    const rrule = buildRRule({
      freq: "monthly",
      interval: 1,
      until: "2025-12-31T00:00:00Z",
    });
    expect(rrule).toContain("UNTIL=");
  });

  it("builds a rule with interval > 1", () => {
    const rrule = buildRRule({ freq: "daily", interval: 3 });
    expect(rrule).toContain("INTERVAL=3");
  });
});

describe("getNextOccurrence", () => {
  it("returns the next date after a given date", () => {
    const rrule = buildRRule({ freq: "daily", interval: 1 });
    const after = new Date("2025-01-15T10:00:00Z");
    const next = getNextOccurrence(rrule, SERIES, after);
    expect(next).toBeInstanceOf(Date);
    expect(next!.getTime()).toBeGreaterThan(after.getTime());
  });

  it("returns null for a completed rule", () => {
    const rrule = buildRRule({
      freq: "daily",
      interval: 1,
      count: 1,
    });
    // After the only occurrence, there should be no next
    const farFuture = new Date("2099-01-01T00:00:00Z");
    const next = getNextOccurrence(rrule, SERIES, farFuture);
    expect(next).toBeNull();
  });

  it("defaults to now when no after date provided", () => {
    const rrule = buildRRule({ freq: "daily", interval: 1 });
    const next = getNextOccurrence(rrule, SERIES);
    expect(next).toBeInstanceOf(Date);
  });
});

describe("getNextOccurrence across DST", () => {
  const daily = "RRULE:FREQ=DAILY;INTERVAL=1";
  const next = (anchorTime: string, after: string) =>
    getNextOccurrence(
      daily,
      { anchorTime, timeZone: "America/New_York" },
      new Date(after),
    )?.toISOString();

  it("keeps the wall-clock time", () => {
    // 09:00 EST, then 09:00 EDT
    expect(next("2026-03-01T14:00:00.000Z", "2026-03-07T14:00:00.000Z")).toBe(
      "2026-03-08T13:00:00.000Z",
    );
  });

  it("moves a skipped time forward by the gap, for that day only", () => {
    const anchor = "2026-03-01T07:30:00.000Z"; // 02:30 EST
    expect(next(anchor, "2026-03-07T07:30:00.000Z")).toBe(
      "2026-03-08T07:30:00.000Z", // 03:30 EDT
    );
    expect(next(anchor, "2026-03-08T07:10:00.000Z")).toBe(
      "2026-03-08T07:30:00.000Z",
    );
    expect(next(anchor, "2026-03-08T07:30:00.000Z")).toBe(
      "2026-03-09T06:30:00.000Z", // 02:30 EDT
    );
  });

  it("fires a repeated time once, on its first pass", () => {
    const anchor = "2026-10-01T05:30:00.000Z"; // 01:30 EDT
    expect(next(anchor, "2026-10-31T05:30:00.000Z")).toBe(
      "2026-11-01T05:30:00.000Z",
    );
    // 01:10 EST, on the second pass
    expect(next(anchor, "2026-11-01T06:10:00.000Z")).toBe(
      "2026-11-02T06:30:00.000Z",
    );
  });
});

describe("getOccurrences", () => {
  it("returns occurrences within a date range", () => {
    const rrule = buildRRule({ freq: "daily", interval: 1 });
    const now = new Date();
    const from = now;
    const to = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const occurrences = getOccurrences(rrule, from, to);
    expect(occurrences.length).toBeGreaterThanOrEqual(7);
  });

  it("returns empty array for range with no occurrences", () => {
    const rrule = buildRRule({
      freq: "yearly",
      interval: 1,
      count: 1,
    });
    const from = new Date("2099-06-01T00:00:00Z");
    const to = new Date("2099-06-30T23:59:59Z");
    const occurrences = getOccurrences(rrule, from, to);
    expect(occurrences).toHaveLength(0);
  });

  it("respects interval spacing", () => {
    const rrule = buildRRule({ freq: "daily", interval: 3 });
    const from = new Date("2025-01-01T00:00:00Z");
    const to = new Date("2025-01-10T23:59:59Z");
    const occurrences = getOccurrences(rrule, from, to);
    if (occurrences.length >= 2) {
      const diff = occurrences[1].getTime() - occurrences[0].getTime();
      const threeDays = 3 * 24 * 60 * 60 * 1000;
      expect(diff).toBe(threeDays);
    }
  });
});

describe("describeRRule", () => {
  it("describes a daily rule", () => {
    const rrule = buildRRule({ freq: "daily", interval: 1 });
    const desc = describeRRule(rrule);
    expect(desc.toLowerCase()).toContain("day");
  });

  it("describes a weekly rule", () => {
    const rrule = buildRRule({ freq: "weekly", interval: 1 });
    const desc = describeRRule(rrule);
    expect(desc.toLowerCase()).toContain("week");
  });

  it("describes a monthly rule", () => {
    const rrule = buildRRule({ freq: "monthly", interval: 1 });
    const desc = describeRRule(rrule);
    expect(desc.toLowerCase()).toContain("month");
  });
});
