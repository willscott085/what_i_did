// @vitest-environment node
// Real JSON-RPC requests through `src/server.ts`, on PGlite.
import { DrizzleQueryError, sql } from "drizzle-orm";
import {
  itemMetadata,
  items,
  itemTags,
  notificationDeliveries,
  pushSubscriptions,
  scheduleHistory,
  schedules,
  tags,
} from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { db, loadServerFns, resetDb } from "~/tests/server-harness";
import type * as ScheduleServer from "~/features/schedules/server";
import type * as TagServer from "~/features/tags/server";
import type * as TaskServer from "~/features/tasks/server";
import server from "~/server";

vi.mock("~/db", () => import("~/tests/server-harness"));
vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: () => new Response("app") },
  createServerEntry: <T>(entry: T) => entry,
}));
vi.mock("~/config/health", () => ({}));

const { fetchSchedules } = await loadServerFns<typeof ScheduleServer>(
  "~/features/schedules/server",
);
const { fetchTags } = await loadServerFns<typeof TagServer>(
  "~/features/tags/server",
);
const { fetchBacklogTasks, fetchTasksByTag } = await loadServerFns<
  typeof TaskServer
>("~/features/tasks/server");

const ZONE = "Pacific/Auckland";
// Noon UTC is the next day in the zone above.
let clock = Date.parse("2027-01-01T12:00:00.000Z");
const TODAY = "2027-01-02";
const YESTERDAY = "2027-01-01";

const VERSIONS = ["2025-11-25", "2026-07-28"] as const;
type Version = (typeof VERSIONS)[number];

const logs: string[] = [];

beforeAll(() => {
  // Without Access, the dev server serves `/mcp`.
  vi.stubEnv("CF_ACCESS_TEAM_DOMAIN", "");
  vi.stubEnv("TZ", ZONE);
});
afterAll(() => vi.unstubAllEnvs());

beforeEach(async () => {
  // The limits count the last minute, so start each test after it.
  vi.useFakeTimers({ toFake: ["Date"] });
  clock += 2 * 60_000;
  vi.setSystemTime(clock);
  logs.length = 0;
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(
        args
          .map((a) =>
            a instanceof Error
              ? `${a.message} ${a.stack} ${JSON.stringify(a)} ${String(a.cause)}`
              : String(a),
          )
          .join(" "),
      );
    });
  }
  await resetDb();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function send(
  method: string,
  params: Record<string, unknown> = {},
  version: Version = "2026-07-28",
) {
  const modern = version === "2026-07-28";
  return server.fetch(
    new Request("http://app.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": version,
        ...(modern && { "mcp-method": method }),
        ...(modern &&
          typeof params.name === "string" && { "mcp-name": params.name }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: modern
          ? {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": version,
                "io.modelcontextprotocol/clientInfo": {
                  name: "test",
                  version: "1",
                },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            }
          : params,
      }),
    }),
  );
}

/** The JSON-RPC message of a response, sent as JSON or as a stream. */
async function message(response: Response) {
  const body = await response.text();
  const data = body.startsWith("{")
    ? body
    : body
        .split("\n")
        .find((line) => line.startsWith("data: {"))!
        .slice(6);
  return JSON.parse(data);
}

async function callTool(name: string, args = {}, version?: Version) {
  const response = await send(
    "tools/call",
    { name, arguments: args },
    version,
  );
  const { result, error } = await message(response);
  if (error) return { isError: true, text: String(error.message) };
  return {
    isError: Boolean(result.isError),
    text: String(result.content[0].text),
  };
}

async function read(name: string, args = {}, version?: Version) {
  const { isError, text } = await callTool(name, args, version);
  expect(isError, text).toBe(false);
  return JSON.parse(text);
}

const STAMP = "2026-12-01T00:00:00.000Z";

async function addItem(
  id: string,
  values: Partial<typeof items.$inferInsert> = {},
) {
  await db.insert(items).values({
    id,
    type: "task",
    title: id,
    userId: DEFAULT_USER_ID,
    dateCreated: STAMP,
    dateUpdated: STAMP,
    ...values,
  });
}

async function addTag(id: string, values = {}) {
  await db.insert(tags).values({
    id,
    name: id,
    userId: DEFAULT_USER_ID,
    dateCreated: STAMP,
    updatedAt: STAMP,
    ...values,
  });
}

async function addSchedule(id: string, itemId: string, values = {}) {
  await db.insert(schedules).values({
    id,
    itemId,
    reminderTime: "2027-02-01T09:00:00.000Z",
    dateCreated: STAMP,
    dateUpdated: STAMP,
    ...values,
  });
}

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

async function seed() {
  await addTag("work");
  await addTag("old", { dateArchived: STAMP });
  await addItem("today", { date: TODAY, content: "x".repeat(301) });
  await addItem("overdue", { date: YESTERDAY });
  await addItem("done", { date: TODAY, dateCompleted: `${YESTERDAY}T12:00:00Z` });
  await addItem("backlog");
  await addItem("sub", { parentItemId: "today" });
  await addItem("note", { type: "note", date: TODAY, content: "a note" });
  await addItem("other-note", { type: "note" });
  await addItem("theirs", { userId: "someone-else" });
  await db.insert(itemTags).values([
    { itemId: "today", tagId: "work" },
    { itemId: "note", tagId: "work" },
  ]);
  await addSchedule("later", "today");
  await addSchedule("sooner", "note", {
    status: "snoozed",
    snoozedUntil: "2027-01-10T09:00:00.000Z",
  });
  await addSchedule("gone", "today", { status: "dismissed" });
}

describe.each(VERSIONS)("protocol %s", (version) => {
  it("lists the read tools, marked read-only", async () => {
    const response = await send("tools/list", {}, version);
    const { result } = await message(response);

    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "get_item",
      "list_notes",
      "list_reminders",
      "list_tags",
      "list_tasks",
      "search_items",
    ]);
    for (const tool of result.tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
    }
  });

  it("calls a tool, with today in the server's zone", async () => {
    await addTag("work");

    const result = await read("list_tags", {}, version);

    expect(result).toMatchObject({ today: TODAY, timeZone: ZONE });
    expect(ids(result.tags)).toEqual(["work"]);
  });
});

it("answers GET with 405", async () => {
  const response = await server.fetch(
    new Request("http://app.test/mcp", {
      headers: { accept: "text/event-stream" },
    }),
  );

  expect(response.status).toBe(405);
});

describe("tool results", () => {
  beforeEach(seed);

  it("list_tasks: today includes overdue, last", async () => {
    const { tasks, nextPage } = await read("list_tasks", { view: "day" });

    expect(ids(tasks)).toEqual(["today", "overdue"]);
    expect(nextPage).toBeNull();
    expect(tasks[0]).toMatchObject({
      content: "x".repeat(300),
      contentTruncated: true,
      subtaskCount: 1,
    });
    const all = await read("list_tasks", {
      view: "day",
      includeCompleted: true,
    });
    expect(ids(all.tasks)).toContain("done");
    const past = await read("list_tasks", { view: "day", date: YESTERDAY });
    expect(ids(past.tasks)).toEqual(["overdue"]);
  });

  it("list_tasks: backlog and tag", async () => {
    const backlog = await read("list_tasks", { view: "backlog" });
    const tagged = await read("list_tasks", { view: "tag", tagId: "work" });

    expect(ids(backlog.tasks)).toEqual(["backlog"]);
    expect(ids(tagged.tasks)).toEqual(["today"]);
  });

  it.each([
    [{ view: "tag" }, "needs a `tagId`"],
    [{ view: "tag", tagId: "nope" }, "No tag has"],
    [{ view: "backlog", date: TODAY }, "`date` is only"],
    [{ view: "day", tagId: "work" }, "`tagId` is only"],
  ])("list_tasks refuses %j", async (args, reason) => {
    const { isError, text } = await callTool("list_tasks", args);

    expect(isError).toBe(true);
    expect(text).toContain(reason);
  });

  it("list_tasks pages by 50", async () => {
    for (let i = 0; i < 50; i++) await addItem(`more-${i}`);

    const first = await read("list_tasks", { view: "backlog" });
    const second = await read("list_tasks", { view: "backlog", page: 2 });

    expect(first.tasks).toHaveLength(50);
    expect(first.nextPage).toBe(2);
    expect(second.tasks).toHaveLength(1);
    expect(second.nextPage).toBeNull();
  });

  /** All pages of a list, as one. */
  async function pages(name: string, key: string, args = {}) {
    const found: { id: string }[][] = [];
    let page: number | null = 1;
    while (page) {
      const result: Record<string, unknown> = await read(name, {
        ...args,
        page,
      });
      found.push(result[key] as { id: string }[]);
      page = result.nextPage as number | null;
    }
    return { sizes: found.map((rows) => rows.length), ids: ids(found.flat()) };
  }

  const numbered = (prefix: string, count: number) =>
    Array.from(
      { length: count },
      (_, i) => `${prefix}-${String(i).padStart(3, "0")}`,
    );

  it("list_tasks: overdue stays last across pages, completed filtered first", async () => {
    const current = numbered("a-current", 60);
    const overdue = numbered("b-overdue", 45);
    for (const id of current) {
      await addItem(id, { date: TODAY, sortOrder: "b" });
      await addItem(`done-${id}`, {
        date: TODAY,
        sortOrder: "a",
        dateCompleted: `${YESTERDAY}T12:00:00Z`,
      });
    }
    // Sorts before the current tasks, so only being overdue puts it last.
    for (const id of overdue) {
      await addItem(id, { date: YESTERDAY, sortOrder: "a" });
    }

    const open = await pages("list_tasks", "tasks", { view: "day" });
    const all = await pages("list_tasks", "tasks", {
      view: "day",
      includeCompleted: true,
    });

    // With the seed's "today" and "overdue", which have the first sort key.
    expect(open.ids.filter((id) => id.includes("-"))).toEqual([
      ...current,
      ...overdue,
    ]);
    expect(open.sizes).toEqual([50, 50, 7]);
    expect(all.ids.slice(0, open.ids.length)).toEqual(open.ids);
    expect(all.sizes).toEqual([50, 50, 50, 18]);
    expect(new Set(all.ids).size).toBe(all.ids.length);
  });

  it("list_tasks: a tag's pages keep its order", async () => {
    await addTag("many");
    const tagged = numbered("t", 101);
    for (const [i, id] of tagged.entries()) {
      await addItem(id, { content: "y".repeat(400) });
      await db.insert(itemTags).values({
        itemId: id,
        tagId: "many",
        sortOrder: `a${String(200 - i)}`,
      });
    }

    const found = await pages("list_tasks", "tasks", {
      view: "tag",
      tagId: "many",
    });

    expect(found.sizes).toEqual([50, 50, 1]);
    expect(found.ids).toEqual([...tagged].reverse());
  });

  it("list_reminders and list_tags page in order", async () => {
    const reminders = numbered("r", 55);
    const many = numbered("u", 55);
    for (const id of reminders) await addSchedule(id, "today");
    for (const id of many) await addTag(id);

    const schedules = await pages("list_reminders", "reminders");
    const active = await pages("list_tags", "tags");
    const all = await pages("list_tags", "tags", { includeArchived: true });

    expect(schedules.sizes).toEqual([50, 7]);
    expect(schedules.ids).toEqual(["sooner", "later", ...reminders]);
    expect(active.sizes).toEqual([50, 6]);
    expect(active.ids).toEqual([...many, "work"]);
    expect(all.ids).toEqual(["old", ...many, "work"]);
  });

  it("leaves the UI's lists whole, with full content", async () => {
    const content = "z".repeat(400);
    for (const id of numbered("ui", 60)) {
      await addItem(id, { content });
      await addSchedule(id, id);
      await addTag(id);
      await db.insert(itemTags).values({ itemId: id, tagId: "work" });
    }

    const backlog = await fetchBacklogTasks();
    const { tasks } = await fetchTasksByTag({ data: { tagId: "work" } });
    const reminders = await fetchSchedules();

    expect(backlog).toHaveLength(61);
    expect(backlog.at(-1)?.notes).toBe(content);
    expect(tasks).toHaveLength(61);
    expect(tasks.at(-1)?.notes).toBe(content);
    expect(reminders).toHaveLength(62);
    expect(reminders.at(-1)?.itemContent).toBe(content);
    expect(await fetchTags()).toHaveLength(62);
  });

  it("list_notes: all, by date and by tag", async () => {
    const all = await read("list_notes");
    const dated = await read("list_notes", { date: TODAY });
    const tagged = await read("list_notes", { tagId: "work" });

    expect(ids(all.notes)).toEqual(["note", "other-note"]);
    expect(ids(dated.notes)).toEqual(["note"]);
    expect(ids(tagged.notes)).toEqual(["note"]);
    expect(dated.notes[0]).toMatchObject({
      content: "a note",
      contentTruncated: false,
    });
    expect((await callTool("list_notes", { tagId: "nope" })).isError).toBe(
      true,
    );
  });

  it("list_reminders: active and snoozed, next first", async () => {
    const { reminders } = await read("list_reminders");

    expect(ids(reminders)).toEqual(["sooner", "later"]);
    expect(reminders[0]).toMatchObject({
      itemId: "note",
      itemType: "note",
      status: "snoozed",
      snoozedUntil: "2027-01-10T09:00:00.000Z",
    });
  });

  it("list_tags: archived only when asked", async () => {
    expect(ids((await read("list_tags")).tags)).toEqual(["work"]);
    const all = await read("list_tags", { includeArchived: true });
    expect(ids(all.tags).sort()).toEqual(["old", "work"]);
  });

  it("search_items: by text and type, without another user's", async () => {
    const found = await read("search_items", { query: "note" });
    const tasks = await read("search_items", { query: "note", type: "task" });

    expect(ids(found.items).sort()).toEqual(["note", "other-note"]);
    expect(tasks.items).toEqual([]);
    const theirs = await read("search_items", { query: "theirs" });
    expect(theirs.items).toEqual([]);
  });

  it.each(["%", "_", "\\"])("search_items takes %s literally", async (char) => {
    await addItem("literal", { title: `50${char}off` });

    const { items: found } = await read("search_items", { query: char });

    expect(ids(found)).toEqual(["literal"]);
  });

  it.each([
    ["search_items", { query: "a\0b" }],
    ["get_item", { id: "a\0b" }],
  ])("%s refuses NUL", async (name, args) => {
    const transaction = vi.spyOn(db, "transaction");

    const { isError, text } = await callTool(name, args);

    expect(isError).toBe(true);
    expect(text).toContain("NUL");
    expect(transaction).not.toHaveBeenCalled();
  });

  it("get_item: content, subtasks, tags and reminders", async () => {
    const item = await read("get_item", { id: "today" });

    expect(item).toMatchObject({
      id: "today",
      content: "x".repeat(301),
      nextOffset: null,
    });
    expect(ids(item.subtasks)).toEqual(["sub"]);
    expect(ids(item.reminders)).toEqual(["later"]);
    expect(item.tags).toHaveLength(1);
    for (const id of ["nope", "theirs"]) {
      expect((await callTool("get_item", { id })).isError).toBe(true);
    }
  });

  it("get_item: long content in parts, without splitting a pair", async () => {
    const content = `${"a".repeat(49_999)}😀b`;
    await addItem("long", { content });

    const first = await read("get_item", { id: "long" });
    const second = await read("get_item", {
      id: "long",
      offset: first.nextOffset,
      partToken: first.partToken,
    });

    expect(first.nextOffset).toBe(49_999);
    expect(first.contentVersion).toBeUndefined();
    expect(second.contentVersion).toEqual(expect.any(String));
    expect(second.nextOffset).toBeNull();
    expect(first.content + second.content).toBe(content);
  });

  it("changes no rows", async () => {
    const snapshot = () =>
      Promise.all(
        [
          items,
          tags,
          itemTags,
          itemMetadata,
          schedules,
          scheduleHistory,
          notificationDeliveries,
          pushSubscriptions,
        ].map((table) => db.select().from(table)),
      );
    const before = await snapshot();

    await read("list_tasks", { view: "day" });
    await read("list_tasks", { view: "tag", tagId: "work" });
    await read("list_notes");
    await read("list_reminders");
    await read("list_tags");
    await read("search_items", { query: "note" });
    await read("get_item", { id: "today" });

    expect(await snapshot()).toEqual(before);
  });

  it.each([
    ["list_tasks", { view: "day" }],
    ["list_notes", {}],
    ["list_reminders", {}],
    ["list_tags", {}],
    ["search_items", { query: "note" }],
    ["get_item", { id: "today" }],
  ])("%s reads in a read-only, timed transaction", async (name, args) => {
    const transaction = db.transaction.bind(db);
    const settings: unknown[] = [];
    vi.spyOn(db, "transaction").mockImplementation((run, config) =>
      transaction(async (tx) => {
        const result = await run(tx);
        const { rows } = await tx.execute(
          sql`SELECT current_setting('statement_timeout') AS timeout, current_setting('transaction_read_only') AS readonly`,
        );
        settings.push(rows[0]);
        return result;
      }, config),
    );

    await read(name, args);

    expect(settings).toEqual([{ timeout: "5s", readonly: "on" }]);
  });
});

describe("limits", () => {
  /** Holds every read until released. */
  function holdReads() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const spy = vi.spyOn(db, "transaction").mockImplementation(async () => {
      await gate;
      return { tags: [], nextPage: null } as never;
    });
    return { spy, release };
  }

  it("refuses a fourth call while three run, then takes more", async () => {
    const { spy, release } = holdReads();
    const running = [1, 2, 3].map(() => callTool("list_tags"));
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(3));

    const fourth = await callTool("list_tags");

    expect(fourth.isError).toBe(true);
    expect(fourth.text).toContain("at once");
    expect(spy).toHaveBeenCalledTimes(3);
    release();
    for (const call of await Promise.all(running)) {
      expect(call.isError).toBe(false);
    }
    expect((await callTool("list_tags")).isError).toBe(false);
  });

  it("refuses the 121st tool call in a minute", async () => {
    vi.spyOn(db, "transaction").mockResolvedValue({} as never);
    for (let i = 0; i < 120; i++) {
      expect((await callTool("list_tags")).isError).toBe(false);
    }

    const refused = await callTool("list_tags");

    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("120 a minute");
    vi.setSystemTime(clock + 60_001);
    expect((await callTool("list_tags")).isError).toBe(false);
    clock += 60_001;
  });

  it("answers the 301st request in a minute with 429", async () => {
    for (let i = 0; i < 300; i++) {
      const response = await send("tools/list");
      expect(response.status).toBe(200);
      await response.text();
    }

    const refused = await send("tools/list");

    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect(refused.headers.get("cache-control")).toBe("no-store");
    vi.setSystemTime(clock + 60_001);
    expect((await send("tools/list")).status).toBe(200);
    clock += 60_001;
  });
});

describe("errors and logs", () => {
  const SECRET = "hunter2-private";

  it("keeps the details of a failed query to itself", async () => {
    const cause = Object.assign(new Error(`invalid input: "${SECRET}"`), {
      severity: "ERROR",
      code: "22P02",
      detail: SECRET,
    });
    vi.spyOn(db, "transaction").mockRejectedValue(
      new DrizzleQueryError("select $1", [SECRET], cause),
    );

    const { isError, text } = await callTool("search_items", {
      query: SECRET,
    });

    expect(isError).toBe(true);
    expect(text).toBe("The tool failed. The server's log says why.");
    expect(logs.join("\n")).toContain("search_items by user failed");
    expect(logs.join("\n")).not.toContain(SECRET);
  });

  it("logs no arguments or content", async () => {
    await addItem("item", { title: SECRET, content: SECRET });

    await read("search_items", { query: SECRET });
    await read("get_item", { id: "item" });
    await callTool("get_item", { id: `${SECRET} not an id` });
    // Shaped like an id, but of no item.
    await callTool("get_item", { id: SECRET });
    await callTool("list_tags", { [SECRET]: SECRET });
    await (await send(SECRET)).text();

    expect(logs.join("\n")).toContain("get_item item by user");
    expect(logs.join("\n")).not.toContain(SECRET);
  });
});

it("uses UTC, with a warning, when TZ is unknown", async () => {
  vi.resetModules();
  vi.stubEnv("TZ", "Mars/Olympus_Mons");
  const { handleMcp } = await import("./handler");

  const response = await handleMcp(
    new Request("http://app.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_tags", arguments: {} },
      }),
    }),
    "user",
  );
  const { result } = await message(response);
  vi.stubEnv("TZ", ZONE);

  expect(JSON.parse(result.content[0].text)).toMatchObject({
    timeZone: "UTC",
    today: YESTERDAY,
  });
  expect(logs.join("\n")).toContain("TZ is not a known time zone");
});
