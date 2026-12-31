import { test, expect } from "@playwright/test";

async function waitForHydration(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.waitForURL(/\/day\//);
  await page.locator("[data-hydrated]").waitFor({ state: "visible" });
}

async function deleteTask(
  page: import("@playwright/test").Page,
  taskName: string,
) {
  const taskInput = page.getByRole("textbox", { name: taskName });
  const taskRow = page.locator(".group\\/task").filter({ has: taskInput });
  await taskRow.hover();
  await taskRow.getByRole("button", { name: "Delete task" }).click();
  await expect(taskInput).not.toBeVisible();
}

async function createBacklogTask(
  page: import("@playwright/test").Page,
  taskName: string,
) {
  await page.getByRole("button", { name: "Add task" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Title").fill(taskName);
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("textbox", { name: taskName })).toBeVisible();
}

test.describe("Backlog", () => {
  test("should navigate to backlog and display tasks", async ({ page }) => {
    await waitForHydration(page);

    // Create a dedicated backlog task so the assertion doesn't depend on
    // seed data that other specs may mutate or delete.
    await page.getByRole("link", { name: "Backlog" }).click();
    await page.waitForURL("/backlog");

    const taskName = `Backlog display ${Date.now()}`;
    await createBacklogTask(page, taskName);

    await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: taskName })).toBeVisible();

    await deleteTask(page, taskName);
  });

  test("should create a task from backlog", async ({ page }) => {
    await waitForHydration(page);

    await page.getByRole("link", { name: "Backlog" }).click();
    await page.waitForURL("/backlog");

    const taskName = `Backlog task ${Date.now()}`;
    await createBacklogTask(page, taskName);

    await deleteTask(page, taskName);
  });

  test("should hide completed tasks until they are shown", async ({ page }) => {
    await waitForHydration(page);

    await page.getByRole("link", { name: "Backlog" }).click();
    await page.waitForURL("/backlog");
    await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();

    // Create a dedicated target task to avoid racing list reorders caused
    // by other specs mutating seed tasks.
    const taskName = `Backlog complete ${Date.now()}`;
    await createBacklogTask(page, taskName);

    const taskInput = page.getByRole("textbox", { name: taskName });
    const taskRow = page.locator(".group\\/task").filter({ has: taskInput });
    const checkbox = taskRow.getByRole("checkbox");

    await checkbox.click();
    await expect(taskInput).toHaveCount(0);

    await page.getByRole("button", { name: /^Show completed/ }).click();
    await expect(checkbox).toBeChecked();

    await page
      .getByRole("button", { name: /^Hide completed/, expanded: true })
      .click();
    await expect(taskInput).toHaveCount(0);

    // Hidden again on the next visit, even if they were shown before.
    await page.getByRole("button", { name: /^Show completed/ }).click();
    await expect(checkbox).toBeChecked();
    await page.getByRole("link", { name: "Notes" }).click();
    // The URL changes before the page does.
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
    await page.getByRole("link", { name: "Backlog" }).click();
    const show = page.getByRole("button", {
      name: /^Show completed/,
      expanded: false,
    });
    await expect(show).toBeVisible();
    await expect(taskInput).toHaveCount(0);

    // A completed task can be reopened.
    await show.click();
    await checkbox.click();
    await expect(checkbox).not.toBeChecked();

    await deleteTask(page, taskName);
  });
});
