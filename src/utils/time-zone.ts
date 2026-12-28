const DAY_MS = 24 * 60 * 60 * 1000;

export const TIME_ZONE_COOKIE = "tz";

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Tell the server which zone the browser is in. */
export function writeTimeZoneCookie(): void {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  document.cookie = `${TIME_ZONE_COOKIE}=${encodeURIComponent(timeZone)}; path=/; max-age=${365 * 24 * 60 * 60}; samesite=lax`;
}

/**
 * Wall-clock reading of an instant in a zone, as a "floating" Date whose UTC
 * fields hold the local time.
 */
export function toWallClock(instant: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)!.value);

  return new Date(
    Date.UTC(
      get("year"),
      get("month") - 1,
      get("day"),
      get("hour"),
      get("minute"),
      get("second"),
      instant.getUTCMilliseconds(),
    ),
  );
}

/**
 * Instant at which a zone's clock shows a floating wall-clock time. As in
 * RFC 5545, a time that DST skips moves forward by the size of the gap, and a
 * time that DST repeats means its first pass.
 */
export function fromWallClock(wall: Date, timeZone: string): Date {
  const withOffsetAt = (probe: number) => {
    const offset = toWallClock(new Date(probe), timeZone).getTime() - probe;
    return new Date(wall.getTime() - offset);
  };
  const before = withOffsetAt(wall.getTime() - DAY_MS);
  const after = withOffsetAt(wall.getTime() + DAY_MS);
  const isExact = (instant: Date) =>
    toWallClock(instant, timeZone).getTime() === wall.getTime();

  return !isExact(before) && isExact(after) ? after : before;
}

/** Calendar date (YYYY-MM-DD) of an instant in a zone. */
export function dateInZone(instant: Date, timeZone: string): string {
  return toWallClock(instant, timeZone).toISOString().slice(0, 10);
}

/** Instant of a time of day, `days` after a calendar date, in a zone. */
export function instantInZone(
  date: string,
  timeZone: string,
  { days = 0, hour = 0 } = {},
): Date {
  const wall = new Date(`${date}T00:00:00.000Z`);
  wall.setUTCDate(wall.getUTCDate() + days);
  wall.setUTCHours(hour);
  return fromWallClock(wall, timeZone);
}
