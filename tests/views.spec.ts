import { test, expect } from "@playwright/test";
for (const width of [1440, 768, 390])
  test("workspace at " + width, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1100 });
    async function shot(name: string) {
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator(".waiting")).toHaveCount(0);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(width);
      if (await page.getByRole("dialog").count())
        expect(
          await page
            .getByRole("dialog")
            .evaluate((d) => d.scrollWidth - d.clientWidth),
        ).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: "docs/screens/" + name + "-" + width + ".png",
        fullPage: true,
        animations: "disabled",
      });
    }
    const button = (s: string | RegExp) =>
      page.getByRole("button", { name: s, exact: typeof s === "string" });
    const close = () => page.keyboard.press("Escape");
    const visit = async (path: string, heading: string) => {
      await page.goto("/" + path);
      await expect(
        page.getByRole("heading", { name: heading, exact: true }).first(),
      ).toBeVisible();
    };
    await page.goto("/");
    await expect(button(/Explore demo/)).toBeVisible();
    await shot("login");
    await button(/Explore demo/).click();
    await expect(page.getByText("Active deals")).toBeVisible();
    await shot("dashboard");
    await button(/Going cold/)
      .first()
      .click();
    await expect(page.locator("button.deal").first()).toBeVisible();
    await visit("companies", "Companies");
    await shot("companies");
    await button("Add company").click();
    await shot("create");
    await close();
    await page.locator("button.deal").first().click();
    await shot("activity");
    await close();
    for (const key of ["News", "Resources", "Team"]) {
      await visit(key.toLowerCase(), key);
      await shot(key.toLowerCase());
    }
    await visit("leads", "AI leads");
    await shot("search");
    await button("Review leads").click();
    await shot("review");
    await button(/DuneLine Logistics/).click();
    await shot("profile");
    await button(/Decision makers/).click();
    await expect(
      page.getByRole("heading", { name: "Maya Rahman" }),
    ).toBeVisible();
    await shot("contacts");
    await close();
    await button("Run history").click();
    await shot("history");
    await visit("outreach", "Outreach");
    await shot("outreach");
    for (const channel of ["email", "linkedin"]) {
      await page
        .locator("button.campaign")
        .filter({ hasText: channel })
        .first()
        .click();
      await shot(channel);
      await close();
    }
    await visit("companies", "Companies");
    await page.getByLabel("Search companies").fill("Azure Supply");
    await page.locator("button.deal").first().click();
    await button("Decision makers").click();
    await shot("crm-contacts");
    await button("Write with Claude").first().click();
    await shot("drafting");
    await close();
    const name = "Archive trial " + width;
    const closed = () => expect(page.getByRole("dialog")).toHaveCount(0);
    await visit("companies", "Companies");
    await button("Add company").click();
    await page.getByLabel("Company name").fill(name);
    await button("Save").click();
    await closed();
    await page.getByLabel("Search companies").fill(name);
    await page.locator("button.deal").first().click();
    await button("Edit").click();
    page.once("dialog", (d) => d.accept());
    await button("Archive").click();
    await closed();
    await expect(page.getByText("No matching companies.")).toBeVisible();
    await page.getByLabel("Filter deals").selectOption("archived");
    await button("Restore").click();
    await expect(page.getByText("No archived companies.")).toBeVisible();
    await page.getByLabel("Filter deals").selectOption("");
    await expect(page.locator("button.deal")).toHaveCount(1);
    expect(errors).toEqual([]);
  });
