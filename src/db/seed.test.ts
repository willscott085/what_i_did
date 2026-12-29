// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { items } from "~/db/schema";
import { db, resetDb } from "~/tests/server-harness";

const database = vi.hoisted(() => ({ name: "" }));

// `seed.ts` asks the connection for its database name, then writes via drizzle.
vi.mock("postgres", () => ({
  default: () =>
    Object.assign(async () => [{ name: database.name }], {
      end: async () => {},
    }),
}));
vi.mock("drizzle-orm/postgres-js", () => ({ drizzle: () => db }));

async function runSeed(databaseName: string, allow?: string) {
  database.name = databaseName;
  vi.stubEnv("ALLOW_DB_SEED", allow);
  vi.resetModules();
  await import("./seed");
}

const itemIds = async () =>
  (await db.select({ id: items.id }).from(items)).map((row) => row.id);

beforeEach(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://unused/unused");
  await resetDb();
  await db.insert(items).values({
    id: "mine",
    type: "task",
    title: "Real data",
    userId: "1",
    dateCreated: "2026-01-01T00:00:00.000Z",
    dateUpdated: "2026-01-01T00:00:00.000Z",
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("seed guard", () => {
  it.each([
    ["whatidid", undefined],
    ["whatidid_test_backup", undefined],
    ["whatidid", "0"],
    ["whatidid", "true"],
  ])(
    "refuses %s with ALLOW_DB_SEED=%s and keeps the data",
    async (name, allow) => {
      await expect(runSeed(name, allow)).rejects.toThrow("Refusing to seed");

      expect(await itemIds()).toEqual(["mine"]);
    },
  );

  it.each([
    ["whatidid_test", undefined],
    ["whatidid", "1"],
  ])("reseeds %s with ALLOW_DB_SEED=%s", async (name, allow) => {
    await runSeed(name, allow);

    const ids = await itemIds();
    expect(ids).toContain("tsk_001");
    expect(ids).not.toContain("mine");
  });
});
