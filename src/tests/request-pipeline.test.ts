// @vitest-environment node
// Requests through the real entry, framework handler and `src/start.ts`.
import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import { db } from "~/tests/server-harness";
import {
  createEventWithSchedule,
  fetchSchedules,
} from "~/features/schedules/server";
import server from "~/server";

vi.mock("~/db", () => import("~/tests/server-harness"));

// The client build of a server function carries its URL.
const urlOf = (fn: unknown) => (fn as { url: string }).url;

function send(path: string, init: RequestInit = {}) {
  return server.fetch(new Request(`http://app.test${path}`, init));
}

function callServerFn(headers: Record<string, string>) {
  return send(urlOf(fetchSchedules), {
    headers: { "x-tsr-serverFn": "true", ...headers },
  });
}

beforeAll(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

it.each<[string, Record<string, string>]>([
  ["cross-site", { "sec-fetch-site": "cross-site" }],
  ["same-site", { "sec-fetch-site": "same-site" }],
  ["opened outside a page", { "sec-fetch-site": "none" }],
  ["from a foreign origin", { origin: "https://evil.test" }],
  ["from a null origin", { origin: "null" }],
])(
  "refuses a server function call that is %s",
  async (_name, headers) => {
    expect((await callServerFn(headers)).status).toBe(403);
  },
  30_000,
);

it.each<[string, Record<string, string>]>([
  ["same-origin", { "sec-fetch-site": "same-origin" }],
  ["from a matching origin", { origin: "http://app.test", host: "app.test" }],
  ["not from a browser", {}],
])("answers a server function call that is %s", async (_name, headers) => {
  const response = await callServerFn(headers);

  expect(response.status).toBe(200);
  expect(response.headers.get("x-tss-serialized")).toBe("true");
});

// A notification click opens the URL with `none` or `same-origin`.
it.each(["none", "same-origin", "same-site", "cross-site"])(
  "does not refuse a page load that is %s",
  async (site) => {
    const response = await send("/reminders", {
      headers: { "sec-fetch-site": site, "sec-fetch-mode": "navigate" },
    });

    expect(response.status).toBeLessThan(400);
  },
  30_000,
);

it("keeps a failed write's values out of the response and the logs", async () => {
  const logs = (["info", "warn", "error"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  await db.execute(sql`
    CREATE FUNCTION fail_write() RETURNS trigger LANGUAGE plpgsql
    AS 'BEGIN RAISE EXCEPTION ''crash'' USING DETAIL = ''secret detail''; END'
  `);
  await db.execute(sql`
    CREATE TRIGGER fail_write BEFORE INSERT ON items
    FOR EACH ROW EXECUTE FUNCTION fail_write()
  `);
  // The input `{ data: { title, reminderTime } }` in the client's wire format.
  const string = (s: string) => ({ t: 1, s });
  const object = (i: number, k: string[], v: object[]) => ({
    t: 10,
    i,
    p: { k, v },
    o: 0,
  });
  const body = {
    t: object(
      0,
      ["data"],
      [
        object(
          1,
          ["title", "reminderTime"],
          [string("secret title"), string("2026-03-02T14:00:00.000Z")],
        ),
      ],
    ),
    f: 63,
    m: [],
  };

  const response = await send(urlOf(createEventWithSchedule), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      "x-tsr-serverFn": "true",
    },
    body: JSON.stringify(body),
  });
  const sent = await response.text();
  const logged = inspect(
    logs.map((log) => log.mock.calls),
    { depth: 10 },
  );

  expect(sent).toContain("Failed query");
  expect(sent).not.toContain("secret");
  expect(logged).not.toContain("secret");
});
