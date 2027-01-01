import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import postgres from "postgres";

const STAMP = "2026-01-01T00:00:00.000Z";

/**
 * A task that an agent renamed, and that the owner renamed after that. Written
 * to the database, as the server serves `/mcp` with writes only if set to.
 */
async function renamedTwice() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const sql = postgres(url, { max: 1 });
  const id = randomUUID();
  const item = `tsk_${id}`;
  const call = `cal_${id}`;
  const names = {
    actor: `e2e-${id}`,
    original: `Original ${id}`,
    agent: `Agent ${id}`,
    owner: `Owner ${id}`,
  };
  try {
    const [{ name }] = await sql`SELECT current_database() AS name`;
    if (!name.endsWith("_test") && process.env.ALLOW_DB_SEED !== "1") {
      throw new Error(`Refusing to write to "${name}"`);
    }
    await sql`INSERT INTO items (id, type, title, user_id, date_created, date_updated)
      VALUES (${item}, 'task', ${names.original}, '1', ${STAMP}, ${STAMP})`;
    // As `agentWrite()` does: the triggers record what happens under the call.
    await sql.begin(async (tx) => {
      await tx`INSERT INTO agent_calls (id, user_id, tool, actor, date)
        VALUES (${call}, '1', 'update_item', ${names.actor}, ${new Date().toISOString()})`;
      await tx`SELECT set_config('app.agent_call', ${call}, true)`;
      await tx`UPDATE items SET title = ${names.agent} WHERE id = ${item}`;
    });
    await sql`UPDATE items SET title = ${names.owner} WHERE id = ${item}`;
    const title = async () => {
      const reader = postgres(url, { max: 1 });
      try {
        const [row] = await reader`SELECT title FROM items WHERE id = ${item}`;
        return row.title as string;
      } finally {
        await reader.end();
      }
    };
    return { ...names, title };
  } finally {
    await sql.end();
  }
}

test("undoes an agent's call after a conflict", async ({ page }) => {
  const { actor, original, owner, title } = await renamedTwice();

  await page.goto("/agents");
  await page.locator("[data-hydrated]").waitFor({ state: "visible" });
  const call = page.getByRole("listitem").filter({ hasText: actor });
  await call.getByRole("button", { name: "Undo", exact: true }).click();

  const drawer = page.getByRole("dialog");
  await drawer.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(drawer.getByText("Nothing was changed.")).toBeVisible();
  await expect(drawer.getByText(/was changed since \(title\)/)).toBeVisible();
  expect(await title()).toBe(owner);

  await drawer.getByRole("button", { name: "Undo anyway" }).click();
  await expect(drawer.getByText("The changes were reverted.")).toBeVisible();
  expect(await title()).toBe(original);
  // The page behind the open drawer is hidden from roles.
  await drawer.getByRole("button", { name: "Close" }).first().click();
  await expect(call.getByText("(undone)")).toBeVisible();
});
