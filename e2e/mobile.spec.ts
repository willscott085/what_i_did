import { test, expect } from "@playwright/test";

test.describe("Mobile navigation", () => {
  test("bottom nav tabs navigate to correct routes", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");

    // Should see bottom nav
    const bottomNav = page.locator("nav.fixed.bottom-0");
    await expect(bottomNav).toBeVisible();

    // Tap Backlog tab
    await bottomNav.getByText("Backlog").click();
    await expect(page).toHaveURL(/\/backlog/);

    // Tap Notes tab
    await bottomNav.getByText("Notes").click();
    await expect(page).toHaveURL(/\/notes/);

    // Tap Reminders tab
    await bottomNav.getByText("Reminders").click();
    await expect(page).toHaveURL(/\/reminders/);

    // Tap Tags tab
    await bottomNav.getByText("Tags").click();
    await expect(page).toHaveURL(/\/tags/);

    // Tap Today tab — should go to /day/
    await bottomNav.getByText("Today").click();
    await expect(page).toHaveURL(/\/day\//);
  });

  test("calendar drawer opens and closes", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");

    // Tap calendar trigger in top bar
    const calendarButton = page.getByLabel("Open calendar");
    await expect(calendarButton).toBeVisible();
    await calendarButton.click();

    // Calendar drawer should be visible with month grid
    const drawer = page.locator("[data-vaul-drawer]");
    await expect(drawer).toBeVisible();

    // The panel covers the overlay on phones, so close it with its button
    await drawer.getByRole("button", { name: "Close" }).click();
    await expect(drawer).not.toBeVisible();
  });

  test("choosing a date in the calendar opens that day", async ({ page }) => {
    await page.goto("/day/2026-05-13");
    await page.locator("[data-hydrated]").waitFor({ state: "visible" });

    await page.getByLabel("Open calendar").click();
    const drawer = page.locator("[data-vaul-drawer]");
    await drawer.locator('[data-calendar-date="2026-05-20"]').click();

    await expect(page).toHaveURL(/\/day\/2026-05-20$/);
    await expect(drawer).not.toBeVisible();
    await expect(page.getByText("Wed, 20 May 2026")).toBeVisible();
  });

  test("row controls are at least 44px, on every page", async ({ page }) => {
    const controls: Record<string, string[]> = {
      "/": ["Drag to move", "Expand subtasks", "Edit task", "Delete task"],
      "/notes": ["Drag to reorder", "Expand note", "Edit note", "Delete note"],
      "/reminders": ["Snooze reminder", "Edit reminder", "Delete reminder"],
    };

    for (const [path, names] of Object.entries(controls)) {
      await page.goto(path);
      await page.locator("[data-hydrated]").waitFor({ state: "visible" });
      const main = page.getByRole("main");
      const targets = names.map((name) =>
        main.getByRole("button", { name }).first(),
      );
      if (path === "/") targets.push(main.getByRole("checkbox").first());

      for (const target of targets) {
        const box = await target.boundingBox();
        expect(box?.width, `${path} ${target}`).toBeGreaterThanOrEqual(44);
        expect(box?.height, `${path} ${target}`).toBeGreaterThanOrEqual(44);
      }
    }
  });

  test("top controls stay below a status-bar inset", async ({ page }) => {
    const inset = 47;

    async function expectBelowInset(locator: ReturnType<typeof page.locator>) {
      const box = await locator.boundingBox();
      expect(box, "control should be on screen").toBeTruthy();
      expect(box!.y).toBeGreaterThanOrEqual(inset);
    }

    await page.goto("/");
    await page.locator("[data-hydrated]").waitFor({ state: "visible" });
    await page.addStyleTag({
      content: `:root { --safe-area-top: ${inset}px !important; }`,
    });

    // Phone and narrow iPad layout: create and calendar sit in the top bar.
    await expectBelowInset(page.getByLabel("Create new item"));
    await expectBelowInset(page.getByLabel("Open calendar"));

    await page.getByLabel("Open calendar").click();
    const drawer = page.locator("[data-vaul-drawer]");
    await expect(drawer).toBeVisible();
    await expectBelowInset(drawer.getByRole("button", { name: "Close" }));
    await drawer.getByRole("button", { name: "Close" }).click();
    await expect(drawer).not.toBeVisible();

    // Wide iPad layout uses the desktop menu, which was also flush with the top.
    await page.setViewportSize({ width: 1032, height: 1376 });
    await expectBelowInset(page.getByRole("link", { name: "Reminders" }));
    await expectBelowInset(page.getByRole("link", { name: "Backlog" }));
  });

  test("no horizontal overflow", async ({ page }) => {
    for (const width of [390, 375, 320]) {
      await page.setViewportSize({ width, height: 700 });
      for (const path of ["/", "/backlog", "/notes", "/reminders", "/tags"]) {
        await page.goto(path);
        await page.locator("[data-hydrated]").waitFor({ state: "visible" });

        // The page scrolls inside <main>, so the body alone does not show it.
        for (const selector of ["body", "main"]) {
          const extra = await page
            .locator(selector)
            .evaluate((el) => el.scrollWidth - el.clientWidth);
          expect(extra, `${path} ${selector} at ${width}px`).toBe(0);
        }
      }
    }
  });
});
