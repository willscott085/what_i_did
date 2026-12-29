// @vitest-environment node
// What the server writes to the log must not hold user content or push
// endpoints. Every private value here contains "secret".
import { inspect } from "node:util";
import { sql, type SQL } from "drizzle-orm";
import webpush from "web-push";
import { itemMetadata, items, pushSubscriptions, schedules } from "~/db/schema";
import { db, loadServerFns, resetDb } from "~/tests/server-harness";
import type * as Ai from "~/features/notes/ai";
import { sendPushNotification } from "~/features/schedules/push";
import { runTick } from "~/features/schedules/scheduler";
import type * as Server from "~/features/schedules/server";

const provider = vi.hoisted(() => {
  process.env.VAPID_PUBLIC_KEY = "public";
  process.env.VAPID_PRIVATE_KEY = "private";
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
  return {
    generateTitle: async () => "secret generated title",
    generateKeywords: async () => ["secretkeyword"],
  };
});
vi.mock("~/db", () => import("~/tests/server-harness"));
vi.mock("~/features/ai/provider", () => ({ getAIProvider: () => provider }));
vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() },
}));

const { createEventWithSchedule } = await loadServerFns<typeof Server>(
  "~/features/schedules/server",
);
const { processNoteWithAI } = await loadServerFns<typeof Ai>(
  "~/features/notes/ai",
);

const send = vi.mocked(webpush.sendNotification);
const ENDPOINT = "https://push.example/secret-endpoint";
const STAMP = "2026-01-01T00:00:00.000Z";

let lines: string[] = [];
const logged = () => lines.join("\n");

async function insertItem(values: Partial<typeof items.$inferInsert> = {}) {
  await db.insert(items).values({
    id: "itm",
    type: "task",
    title: "secret title",
    userId: "1",
    dateCreated: STAMP,
    dateUpdated: STAMP,
    ...values,
  });
}

async function insertDueSchedule() {
  await insertItem();
  await db.insert(schedules).values({
    id: "sch",
    itemId: "itm",
    reminderTime: STAMP,
    cloneOnFire: true,
    dateCreated: STAMP,
    dateUpdated: STAMP,
  });
}

async function subscribe() {
  await db.insert(pushSubscriptions).values({
    id: "psb",
    userId: "1",
    endpoint: ENDPOINT,
    p256dh: "p",
    auth: "a",
    dateCreated: STAMP,
  });
}

/** Makes matching statements fail the way Postgres does, quoting a value. */
async function failOn(event: SQL, run: () => Promise<unknown>) {
  await db.execute(sql`
    CREATE FUNCTION fail_write() RETURNS trigger LANGUAGE plpgsql
    AS 'BEGIN RAISE EXCEPTION ''crash'' USING DETAIL = ''secret detail''; END'
  `);
  await db.execute(
    sql`CREATE TRIGGER fail_write BEFORE ${event} FOR EACH ROW EXECUTE FUNCTION fail_write()`,
  );
  try {
    await run();
  } finally {
    await db.execute(sql`DROP FUNCTION fail_write CASCADE`);
  }
}

beforeEach(async () => {
  await resetDb();
  send.mockReset();
  send.mockResolvedValue({ statusCode: 201, body: "", headers: {} });
  lines = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      lines.push(args.map((arg) => inspect(arg, { depth: 10 })).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("creating a reminder does not log its title", async () => {
  await createEventWithSchedule({
    data: { title: "secret title", reminderTime: STAMP },
  });

  expect(logged()).toContain("Creating event+schedule");
  expect(logged()).not.toContain("secret");
});

it("firing a reminder does not log its title", async () => {
  await subscribe();
  await insertDueSchedule();

  await runTick();

  expect(send).toHaveBeenCalledTimes(1);
  expect(logged()).toContain("Fired sch");
  expect(logged()).not.toContain("secret");
});

it("a push does not log the notification text", async () => {
  await subscribe();

  await sendPushNotification("1", {
    title: "secret title",
    body: "secret body",
  });

  expect(logged()).toContain("[push] Sending");
  expect(logged()).not.toContain("secret");
});

it.each([
  ["an error status", { statusCode: 500 }],
  ["no response", {}],
])("a push failing with %s does not log the endpoint", async (_name, extra) => {
  await subscribe();
  // web-push errors carry the subscription's endpoint.
  send.mockRejectedValue(
    Object.assign(new Error("rejected"), { endpoint: ENDPOINT, ...extra }),
  );

  await sendPushNotification("1", { title: "Reminder", body: "" });

  expect(logged()).toContain("Push send error:");
  expect(logged()).not.toContain("secret");
});

it("a failed prune does not log the endpoint", async () => {
  await subscribe();
  send.mockRejectedValue(Object.assign(new Error("gone"), { statusCode: 410 }));

  await failOn(sql`DELETE ON push_subscriptions`, () =>
    sendPushNotification("1", { title: "Reminder", body: "" }),
  );

  expect(logged()).toContain("Failed to prune subscription:");
  expect(logged()).not.toContain("secret");
});

it.each([
  ["firing", sql`INSERT ON items`, "Failed on schedule sch"],
  ["queuing", sql`INSERT ON notification_deliveries`, "Failed on schedule sch"],
  [
    "claiming a delivery",
    sql`UPDATE ON notification_deliveries`,
    "Failed on delivery",
  ],
])("a database error while %s is redacted", async (_name, event, message) => {
  await insertDueSchedule();

  await failOn(event, runTick);

  expect(logged()).toContain(message);
  expect(logged()).not.toContain("secret");
});

it("processing a note does not log its text, title or keywords", async () => {
  await insertItem({ type: "note", title: "", content: "secret ".repeat(20) });
  await db.insert(itemMetadata).values({ itemId: "itm" });

  await processNoteWithAI({ data: { noteId: "itm" } });

  expect(logged()).toContain("AI generated title");
  expect(logged()).toContain("AI generated 1 keywords");
  expect(logged()).not.toContain("secret");
});

it.each([
  ["title", sql`UPDATE ON items`],
  ["keywords", sql`UPDATE ON item_metadata`],
])("a failed write of an AI %s is redacted", async (_name, event) => {
  await insertItem({ type: "note", title: "", content: "secret ".repeat(20) });
  await db.insert(itemMetadata).values({ itemId: "itm" });

  await failOn(event, () => processNoteWithAI({ data: { noteId: "itm" } }));

  expect(logged()).toContain("AI processing failed for note itm");
  expect(logged()).not.toContain("secret");
});
