// @vitest-environment node
import { parse } from "node:url";
import { describe, expect, it } from "vitest";
import { isoDate, isoDatetime } from "~/utils/validation";
import { buildRRule } from "./recurrence";
import type { RecurrencePattern } from "./types";
import { pushEndpoint, rruleString } from "./validation";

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

describe("pushEndpoint", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/dQw4-x_Y:APA91bH-abc_123",
    "https://fcm.googleapis.com/wp/dQw4-x_Y:APA91bH",
    "https://jmt17.google.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAAAB-x_y",
    "https://web.push.apple.com/QGshX-abc_123",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2bx%3d",
    "https://FCM.GOOGLEAPIS.COM/abc",
    "https://fcm.googleapis.com:443/abc",
  ])("accepts %s", (endpoint) => {
    expect(pushEndpoint.safeParse(endpoint).success).toBe(true);
    expect(parse(endpoint).hostname).toBe(new URL(endpoint).hostname);
  });

  it.each([
    "not a url",
    "http://fcm.googleapis.com/abc",
    "https://fcm.googleapis.com:8443/abc",
    "https://user:pw@fcm.googleapis.com/abc",
    "https://fcm.googleapis.com@evil.com/abc",
    "https://evil.com\\@fcm.googleapis.com/abc",
    "https://evil.com/?u=https://fcm.googleapis.com",
    "https://evil.com#.push.apple.com",
    "https://googleapis.com/abc",
    "https://evilfcm.googleapis.com/abc",
    "https://evil-push.apple.com/abc",
    "https://fcm.googleapis.com.evil.com/abc",
    "https://notify.windows.com.evil.com/abc",
    "https://fcm.googleapis.cоm/abc", // Cyrillic o
    "https://localhost/abc",
    "https://127.0.0.1/abc",
    "https://2130706433/abc",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.1/abc",
    "https://[::1]/abc",
    "https://[::ffff:127.0.0.1]/abc",
  ])("refuses %s", (endpoint) => {
    expect(pushEndpoint.safeParse(endpoint).success).toBe(false);
  });

  // web-push picks the host to connect to with the legacy `url.parse`, which
  // reads some strings differently from `new URL`.
  it.each([
    "https://evil.com;.push.apple.com/abc",
    "https://127.0.0.1;.push.apple.com/abc",
    "https://evil.com'.push.apple.com/abc",
    "https://fcm%2Egoogleapis.com/abc",
    "https:fcm.googleapis.com/abc",
    "https:/fcm.googleapis.com/abc",
    " https://fcm.googleapis.com/abc",
  ])("refuses a spelling web-push could misread: %j", (endpoint) => {
    expect(pushEndpoint.safeParse(endpoint).success).toBe(false);
  });

  it("agrees with url.parse on the host of every accepted character", () => {
    const disagreements = Array.from({ length: 0x250 }, (_, code) => [
      `https://evil.com${String.fromCharCode(code)}.push.apple.com/abc`,
      `https://web${String.fromCharCode(code)}push.apple.com/abc`,
    ])
      .flat()
      .filter(
        (endpoint) =>
          pushEndpoint.safeParse(endpoint).success &&
          parse(endpoint).hostname !== new URL(endpoint).hostname,
      );

    expect(disagreements).toEqual([]);
  });
});
