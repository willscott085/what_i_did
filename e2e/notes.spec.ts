import { test, expect, type Page } from "@playwright/test";

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.locator("[data-hydrated]").waitFor({ state: "visible" });
}

/** Creates a note from any page; on a day page it gets that day. */
async function createNote(page: Page, content: string, title?: string) {
  await page.getByRole("button", { name: /^New note/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Content").fill(content);
  if (title) await dialog.getByLabel("Title").fill(title);
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).not.toBeVisible();
}

const noteRow = (page: Page, text: string) =>
  page.locator(".group\\/task").filter({ hasText: text });

async function deleteNote(page: Page, text: string) {
  const row = noteRow(page, text);
  await row.hover();
  await row.getByRole("button", { name: "Delete note" }).click();
  await expect(row).toHaveCount(0);
}

test.describe("Notes", () => {
  test("creates a note, shows it on its day, and expands it", async ({
    page,
  }) => {
    const id = Date.now();
    await open(page, "/day/2031-03-04");
    await createNote(
      page,
      ["First line", "Second line", "Third line", `End of ${id}`].join("\n\n"),
      `Note ${id}`,
    );

    const row = noteRow(page, `Note ${id}`);
    await expect(row).toBeVisible();

    const end = row.getByText(`End of ${id}`);
    await expect(end).not.toBeInViewport();
    await row.hover();
    await row.getByRole("button", { name: "Expand note" }).click();
    await expect(end).toBeInViewport();

    await deleteNote(page, `Note ${id}`);
  });

  test("keeps a new order after a reload", async ({ page }) => {
    const id = Date.now();
    await open(page, "/day/2031-03-05");
    // With titles, so that no title is generated in the background.
    await createNote(page, "Note", `First ${id}`);
    await createNote(page, "Note", `Second ${id}`);

    const order = () =>
      page
        .locator(".group\\/task")
        .filter({ hasText: String(id) })
        .allInnerTexts();
    await expect
      .poll(order)
      .toEqual([
        expect.stringContaining("First"),
        expect.stringContaining("Second"),
      ]);

    await noteRow(page, `First ${id}`)
      .getByRole("button", { name: "Drag to reorder" })
      .focus();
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

    await page.reload();
    await page.locator("[data-hydrated]").waitFor({ state: "visible" });
    await expect
      .poll(order)
      .toEqual([
        expect.stringContaining("Second"),
        expect.stringContaining("First"),
      ]);

    await deleteNote(page, `First ${id}`);
    await deleteNote(page, `Second ${id}`);
  });

  test("finds a note by search and by tag", async ({ page }) => {
    await open(page, "/notes");
    const jenkins = page.getByText("Jenkins Pipeline Staging Issue");
    const review = page.getByText("Q1 Performance Review Notes");
    await expect(jenkins).toBeVisible();
    await expect(review).toBeVisible();

    await page.getByLabel("Search notes").fill("jenkins");
    await expect(review).not.toBeVisible();
    await expect(jenkins).toBeVisible();

    await page.getByLabel("Search notes").fill("");
    await expect(review).toBeVisible();

    // Seeded: the Jenkins note has the tag "backend", the review has none.
    await page.getByText("Filter by tag…").click();
    await page.getByRole("button", { name: "backend", exact: true }).click();
    await expect(review).not.toBeVisible();
    await expect(jenkins).toBeVisible();
  });
});
