import { expect, test } from "@playwright/test";
test("Dashboard search, incoming enquiry and shared research detail", async ({
  page,
}) => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith("_test"))
    throw Error("Use a test database");
  process.env.DATABASE_URL = url;
  process.env.NODE_ENV = "test";
  const { pool } = await import("../apps/api/db");
  const { work } = await import("../apps/api/leads");
  const { enrichOne } = await import("../apps/api/research");
  try {
    await page.setViewportSize({ width: 1440, height: 1020 });
    const { register } = await import("../apps/api/auth");
    const email = crypto.randomUUID() + "@example.test",
      password = crypto.randomUUID();
    await register(email, password, "Website workflow", "Asia/Kolkata");
    const login = await page.request.post("/api/v1/auth/login", {
      headers: { "x-astra": "1" },
      data: { email, password },
    });
    expect(login.ok()).toBeTruthy();
    await page.goto("/");
    await expect(page.getByText("Team lead inbox")).toBeVisible();
    const user = await (await page.request.get("/api/v1/workspaces")).json();
    const toggle = page.getByRole("switch", {
      name: "Automatic enquiry research",
    });
    if ((await toggle.getAttribute("aria-checked")) === "false")
      await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Test enquiry" }).click();
    await expect(page.getByText("Demo enquiry received.")).toBeVisible();
    await enrichOne(user.w);
    await page.getByRole("button", { name: "Recent", exact: true }).click();
    await page
      .getByLabel("Target customers")
      .fill(
        "Packaging manufacturers in Ahmedabad looking for website redesign and lead generation.",
      );
    await page.getByRole("button", { name: "Find sample leads" }).click();
    await expect(page.getByText("Search queued")).toBeVisible();
    await work(user.w);
    await page.getByRole("button", { name: "Refresh lead inbox" }).click();
    await expect(
      page.getByRole("button", { name: /Riverpack Cartons/ }),
    ).toBeVisible();
    const item = page.getByRole("button", {
      name: /Westport Demo.*Researched/,
    });
    await expect(item).toBeVisible();
    await expect(page.locator(".toast")).toHaveCount(0);
    await page.screenshot({
      path:
        process.env.REFRESH_SCREENSHOTS === "true"
          ? "docs/screens/lead-workflow.png"
          : "test-results/lead-workflow.png",
      animations: "disabled",
    });
    await item.click();
    await expect(
      page.getByText("Company research", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Freight & logistics/).first()).toBeVisible();
    await page.goto("/");
    await page
      .getByRole("button", { name: /Connect website|Manage forms/ })
      .click();
    await expect(
      page.getByRole("button", { name: "Copy endpoint" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Create form binding" }),
    ).toBeVisible();
  } finally {
    await pool.end();
  }
});
