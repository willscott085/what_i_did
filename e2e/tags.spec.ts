import { test, expect } from "@playwright/test";

async function goToTags(page: import("@playwright/test").Page) {
  await page.goto("/tags");
  await page.locator("[data-hydrated]").waitFor({ state: "visible" });
  // Wait for the heading to confirm the page loaded
  await expect(page.getByRole("heading", { name: "Tags" })).toBeVisible();
}

test.describe("Tags", () => {
  test("should display tags on the tags page", async ({ page }) => {
    await goToTags(page);

    // Verify seeded tags are visible
    await expect(page.getByText("frontend")).toBeVisible();
    await expect(page.getByText("backend")).toBeVisible();
    await expect(page.getByText("urgent")).toBeVisible();
    await expect(page.getByText("review")).toBeVisible();
  });

  test("should filter tags with search", async ({ page }) => {
    await goToTags(page);

    // Wait for tags to appear before filtering
    await expect(page.getByText("frontend")).toBeVisible();

    const searchInput = page.getByLabel("Search tags");
    await searchInput.fill("front");

    // Only matching tag should be visible
    await expect(page.getByText("frontend")).toBeVisible();
    await expect(page.getByText("backend")).not.toBeVisible();
    await expect(page.getByText("urgent")).not.toBeVisible();
  });

  test("should show empty message when no tags match search", async ({
    page,
  }) => {
    await goToTags(page);

    await page.getByLabel("Search tags").fill("nonexistent");
    await expect(page.getByText("No tags match your search.")).toBeVisible();
  });

  test("should navigate to tag detail view", async ({ page }) => {
    await goToTags(page);

    await expect(page.getByText("backend")).toBeVisible();
    await page.getByText("backend").click();
    await page.waitForURL(/\/tag\//);

    // Tag name is an h2 with role="button" (for inline editing)
    await expect(page.getByRole("button", { name: "backend" })).toBeVisible();
  });

  test("should inline edit a tag name", async ({ page }) => {
    await goToTags(page);

    await expect(page.getByText("review")).toBeVisible();
    await page.getByText("review").click();
    await page.waitForURL(/\/tag\//);

    // Click the tag name button to start editing
    const heading = page.getByRole("button", { name: "review", exact: true });
    await heading.click();

    // Type a new name
    const input = page.locator('input[class*="text-lg"]');
    await input.fill("code-review");
    await input.press("Enter");

    // Verify the name updates
    await expect(
      page.getByRole("button", { name: "code-review" }),
    ).toBeVisible();

    // Revert the name back
    await page.getByRole("button", { name: "code-review" }).click();
    const revertInput = page.locator('input[class*="text-lg"]');
    await revertInput.fill("review");
    await revertInput.press("Enter");
  });

  test("should inline edit a tag description", async ({ page }) => {
    await goToTags(page);

    await expect(page.getByText("frontend")).toBeVisible();
    await page.getByText("frontend").click();
    await page.waitForURL(/\/tag\//);

    // Wait for tag detail content to load
    await expect(
      page.getByRole("button", { name: "frontend", exact: true }),
    ).toBeVisible();

    // Click description area to start editing
    const descArea = page.getByText("UI and client-side work");
    await descArea.click();

    // Edit description
    const textarea = page.locator('textarea[placeholder="Add a description…"]');
    await textarea.fill("Frontend UI and client-side development work");
    await textarea.blur();

    // Verify it's saved
    await expect(
      page.getByText("Frontend UI and client-side development work"),
    ).toBeVisible();

    // Revert
    await page
      .getByText("Frontend UI and client-side development work")
      .click();
    const revertTextarea = page.locator(
      'textarea[placeholder="Add a description…"]',
    );
    await revertTextarea.fill("UI and client-side work");
    await revertTextarea.blur();
  });

  test("should show tasks associated with a tag", async ({ page }) => {
    await goToTags(page);

    await expect(page.getByText("backend")).toBeVisible();
    await page.getByText("backend").click();
    await page.waitForURL(/\/tag\//);

    // backend tag is associated with tsk_001 and tsk_002
    await expect(
      page.getByRole("textbox", { name: "Plan Q4 roadmap" }),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Refactor legacy auth module" }),
    ).toBeVisible();
  });

  /** Creates a tag and opens its page. */
  async function openNewTag(page: import("@playwright/test").Page) {
    const name = `e2e-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    await goToTags(page);
    await page.getByRole("button", { name: "Add tag" }).click();
    await page.getByLabel("New tag name").fill(name);
    const created = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.ok(),
    );
    await page.getByLabel("New tag name").press("Enter");
    await created;
    // The link has a temporary id until the list is fetched again.
    const link = page.getByRole("main").getByRole("link", { name });
    await expect(link).not.toHaveAttribute("href", /optimistic/);
    await link.click();
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
    return name;
  }

  /** Pins the open tag, and waits until that is saved. */
  async function pinTag(page: import("@playwright/test").Page) {
    const saved = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.ok(),
    );
    await page.getByRole("button", { name: "Pin to navigation" }).click();
    await saved;
    await expect(
      page.getByRole("button", { name: "Unpin from navigation" }),
    ).toBeVisible();
  }

  async function deleteTag(page: import("@playwright/test").Page) {
    await page.getByRole("button", { name: "Delete tag" }).click();
    await page
      .getByRole("dialog", { name: "Delete tag" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page).toHaveURL(/\/tags$/);
  }

  test("pins a tag to the navigation, and unpins it", async ({ page }) => {
    const name = await openNewTag(page);
    const pin = page.getByRole("navigation").getByRole("link", { name });
    await expect(pin).toHaveCount(0);

    await pinTag(page);
    await expect(pin).toBeVisible();

    // It is saved, and works from another page.
    await page.goto("/backlog");
    await page.locator("[data-hydrated]").waitFor({ state: "visible" });
    await pin.click();
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Unpin from navigation" }).click();
    await expect(pin).toHaveCount(0);
    await deleteTag(page);
  });

  test("scrolls pinned tags that do not fit", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 700 });
    const names: string[] = [];
    for (let i = 0; i < 5; i++) {
      names.push(await openNewTag(page));
      await pinTag(page);
    }

    const nav = page.getByRole("navigation");
    const list = nav.getByRole("list", { name: "Pinned tags" });
    const { scroll, client } = await list.evaluate((el) => ({
      scroll: el.scrollWidth,
      client: el.clientWidth,
    }));
    expect(scroll).toBeGreaterThan(client);

    // The page itself does not grow, and the main links stay in view.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(1024);
    for (const name of ["Reminders", "Notes", "Tags", "Backlog"]) {
      await expect(nav.getByRole("link", { name, exact: true })).toBeInViewport(
        { ratio: 1 },
      );
    }

    const last = list.getByRole("link", { name: names.at(-1) });
    await expect(last).not.toBeInViewport();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();

    for (const name of names) {
      await list.getByRole("link", { name }).click();
      await expect(
        page.getByRole("button", { name, exact: true }),
      ).toBeVisible();
      await deleteTag(page);
    }
  });

  test("deletes a tag in use, and keeps the task", async ({ page }) => {
    const name = await openNewTag(page);
    const taskName = `Tagged ${name}`;
    await page.getByRole("button", { name: "Add task" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Title").fill(taskName);
    await dialog.getByRole("button", { name: "Create" }).click();
    const task = page.getByRole("textbox", { name: taskName });
    await expect(task).toBeVisible();

    await deleteTag(page);
    await expect(page.getByRole("link", { name })).toHaveCount(0);

    await page.getByRole("link", { name: "Backlog" }).click();
    await expect(task).toBeVisible();
    const row = page.locator(".group\\/task").filter({ has: task });
    await expect(row.getByRole("link")).toHaveCount(0);

    await row.hover();
    await row.getByRole("button", { name: "Delete task" }).click();
    await expect(task).toHaveCount(0);
  });

  test("archives a tag, hides it, and brings it back", async ({ page }) => {
    const name = await openNewTag(page);
    await pinTag(page);
    const pin = page.getByRole("navigation").getByRole("link", { name });
    const link = page.getByRole("main").getByRole("link", { name });

    const saved = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.ok(),
    );
    await page.getByRole("button", { name: "Archive tag", exact: true }).click();
    await saved;
    await expect(
      page.getByRole("button", { name: "Unarchive tag" }),
    ).toBeVisible();
    await expect(pin).toHaveCount(0);

    // Hidden on the Tags page until archived tags are shown.
    await goToTags(page);
    const show = page.getByRole("button", {
      name: /^Show archived/,
      expanded: false,
    });
    await expect(show).toBeVisible();
    await expect(link).toHaveCount(0);

    await page.getByLabel("Search tags").fill(name);
    await expect(
      page.getByText("Only archived tags match your search."),
    ).toBeVisible();
    await show.click();
    await link.click();

    await page.getByRole("button", { name: "Unarchive tag" }).click();
    await expect(pin).toBeVisible();
    await page.getByRole("link", { name: "Tags", exact: true }).click();
    await expect(link).toBeVisible();

    await link.click();
    await deleteTag(page);
  });

  test("hides completed tasks, but not on their day", async ({ page }) => {
    const name = await openNewTag(page);
    const taskName = `Done ${name}`;
    await page.getByRole("button", { name: "Add task" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Title").fill(taskName);
    await dialog.getByRole("button", { name: "Create" }).click();
    const task = page.getByRole("textbox", { name: taskName });
    const row = page.locator(".group\\/task").filter({ has: task });
    const checkbox = row.getByRole("checkbox");
    // Shown once it is saved, so the next POST is the completion.
    await expect(task).toBeVisible();

    const saved = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.ok(),
    );
    await checkbox.click();
    await saved;
    await expect(page.getByText("No open tasks with this tag.")).toBeVisible();
    await expect(task).toHaveCount(0);

    // The day it was completed on still shows it.
    await page.goto("/");
    await page.locator("[data-hydrated]").waitFor({ state: "visible" });
    await expect(checkbox).toBeChecked();
    await row.getByRole("link", { name }).click();

    await page.getByRole("button", { name: "Show completed (1)" }).click();
    await expect(checkbox).toBeChecked();
    await page.getByRole("button", { name: "Hide completed (1)" }).click();
    await expect(task).toHaveCount(0);

    await page.getByRole("button", { name: "Show completed (1)" }).click();
    await row.hover();
    await row.getByRole("button", { name: "Delete task" }).click();
    await expect(page.getByText("No tasks with this tag.")).toBeVisible();
    await deleteTag(page);
  });

  test("keeps its own order of tasks", async ({ page }) => {
    const name = await openNewTag(page);
    const tasks = page.getByRole("main").getByRole("textbox", { name });
    const titles = () =>
      tasks.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
    const [first, second] = [`First ${name}`, `Second ${name}`];
    for (const title of [first, second]) {
      await page.getByRole("button", { name: "Add task" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Title").fill(title);
      await dialog.getByRole("button", { name: "Create" }).click();
      await expect(page.getByRole("textbox", { name: title })).toBeVisible();
    }
    await expect.poll(titles).toEqual([first, second]);

    await page.getByRole("button", { name: "Drag to move" }).first().focus();
    await page.keyboard.press("Space");
    // What a screen reader is told: first over its own place, then the next.
    const status = page.getByRole("status").filter({ hasText: /moved over/ });
    await expect(status).toBeAttached();
    const start = (await status.textContent())!;
    await page.keyboard.press("ArrowDown");
    await expect(status).not.toHaveText(start);
    const saved = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.ok(),
    );
    await page.keyboard.press("Space");
    await saved;
    await expect.poll(titles).toEqual([second, first]);

    await page.reload();
    await page.locator("[data-hydrated]").waitFor({ state: "visible" });
    await expect.poll(titles).toEqual([second, first]);

    // The Backlog has the same tasks, in their own order.
    await page.getByRole("link", { name: "Backlog" }).click();
    await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
    await expect.poll(titles).toEqual([first, second]);

    await page.getByRole("link", { name }).first().click();
    for (const title of [first, second]) {
      const task = page.getByRole("textbox", { name: title });
      const row = page.locator(".group\\/task").filter({ has: task });
      await row.hover();
      await row.getByRole("button", { name: "Delete task" }).click();
      await expect(task).toHaveCount(0);
    }
    await deleteTag(page);
  });
});
