import { RRule } from "rrule";
import { fromWallClock, toWallClock } from "~/utils/time-zone";
import type { RecurrencePattern, Weekday } from "./types";

const FREQ_MAP = {
  daily: RRule.DAILY,
  weekly: RRule.WEEKLY,
  monthly: RRule.MONTHLY,
  yearly: RRule.YEARLY,
} as const;

const DAY_MAP: Record<Weekday, (typeof RRule)["MO"]> = {
  MO: RRule.MO,
  TU: RRule.TU,
  WE: RRule.WE,
  TH: RRule.TH,
  FR: RRule.FR,
  SA: RRule.SA,
  SU: RRule.SU,
};

/** Longer than any DST gap. */
const DST_MARGIN_MS = 3 * 60 * 60 * 1000;

/**
 * Get the next occurrence after a given date (defaults to now). The series
 * starts at `anchorTime` and repeats at the same wall-clock time in
 * `timeZone`; see `fromWallClock` for times that DST skips or repeats.
 */
export function getNextOccurrence(
  rruleStr: string,
  series: { anchorTime: string; timeZone: string | null },
  after: Date = new Date(),
): Date | null {
  const timeZone = series.timeZone ?? "UTC";
  const options = RRule.parseString(rruleStr);
  const rule = new RRule({
    ...options,
    dtstart: toWallClock(new Date(series.anchorTime), timeZone),
    tzid: null,
    until: options.until && toWallClock(options.until, timeZone),
  });

  // Wall-clock order differs from real order around a DST change, so start
  // early and compare instants.
  let wall = rule.after(
    new Date(toWallClock(after, timeZone).getTime() - DST_MARGIN_MS),
  );
  while (wall) {
    const instant = fromWallClock(wall, timeZone);
    if (instant > after) return instant;
    wall = rule.after(wall);
  }
  return null;
}

/**
 * Anchor for a new rule: the old anchor's time of day on the date of
 * `reminderTime`. If DST skips that time there, step back whole periods of the
 * rule, so the shifted time does not become the series time.
 */
export function reanchor(
  rruleStr: string,
  series: { anchorTime: string; timeZone: string | null },
  reminderTime: string,
): string {
  const timeZone = series.timeZone ?? "UTC";
  const { freq, interval = 1 } = RRule.parseString(rruleStr);
  const byMonth = freq === RRule.MONTHLY || freq === RRule.YEARLY;
  const months = freq === RRule.YEARLY ? 12 : 1;
  const days = freq === RRule.WEEKLY ? 7 : 1;

  const time = toWallClock(new Date(series.anchorTime), timeZone);
  const target = toWallClock(new Date(reminderTime), timeZone);
  target.setUTCHours(
    time.getUTCHours(),
    time.getUTCMinutes(),
    time.getUTCSeconds(),
    time.getUTCMilliseconds(),
  );

  for (let periods = 0; ; periods++) {
    const wall = new Date(target);
    if (byMonth) {
      wall.setUTCMonth(wall.getUTCMonth() - periods * interval * months);
      // The month is too short for this day.
      if (wall.getUTCDate() !== target.getUTCDate()) continue;
    } else {
      wall.setUTCDate(wall.getUTCDate() - periods * interval * days);
    }
    const instant = fromWallClock(wall, timeZone);
    if (toWallClock(instant, timeZone).getTime() === wall.getTime()) {
      return instant.toISOString();
    }
  }
}

/** Get all occurrences within a date range (inclusive) */
export function getOccurrences(rruleStr: string, from: Date, to: Date): Date[] {
  const rule = RRule.fromString(rruleStr);
  return rule.between(from, to, true);
}

/** Build an RRULE string from a UI-friendly pattern */
export function buildRRule(pattern: RecurrencePattern): string {
  const options: ConstructorParameters<typeof RRule>[0] = {
    freq: FREQ_MAP[pattern.freq],
    interval: pattern.interval,
  };

  if (pattern.byDay && pattern.byDay.length > 0) {
    options.byweekday = pattern.byDay.map((d) => DAY_MAP[d]);
  }

  if (pattern.until) {
    options.until = new Date(pattern.until);
  }

  if (pattern.count !== undefined) {
    options.count = pattern.count;
  }

  const rule = new RRule(options);
  return rule.toString();
}

/** Describe an RRULE as a human-readable string */
export function describeRRule(rruleStr: string): string {
  const rule = RRule.fromString(rruleStr);
  return rule.toText();
}
