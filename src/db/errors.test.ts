// @vitest-environment node
import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import { items } from "./schema";
import { redactDbError } from "./errors";
import { db } from "~/tests/server-harness";

const now = "2026-01-01T00:00:00.000Z";

async function failure(query: Promise<unknown>) {
  const err: unknown = await query.then(
    () => expect.fail("The query succeeded"),
    (reason: unknown) => reason,
  );
  return { before: inspect(err), after: inspect(redactDbError(err)) };
}

it("drops the parameters and row values of a failed insert", async () => {
  const { before, after } = await failure(
    db.insert(items).values({
      id: "itm",
      userId: "1",
      type: "secret type" as "note",
      title: "secret title",
      content: "secret\n    at content",
      dateCreated: now,
      dateUpdated: now,
    }),
  );

  expect(before).toContain("secret title");
  expect(after).not.toContain("secret");
  expect(after).toContain('Failed query: insert into "items"');
  expect(after).toContain("code: '23514'");
  expect(after).toContain("errors.test.ts");
});

it("drops a value that Postgres quotes in its message", async () => {
  const { before, after } = await failure(
    db.execute(sql`SELECT ${"secret"}::text::int`),
  );

  expect(before).toContain("secret");
  expect(after).not.toContain("secret");
  expect(after).toContain("code: '22P02'");
});

it("returns other errors unchanged", () => {
  const err = new Error("no rows");

  expect(redactDbError(err)).toBe(err);
  expect(redactDbError("text")).toBe("text");
});
