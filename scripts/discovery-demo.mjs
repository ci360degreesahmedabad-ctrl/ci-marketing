// Isolated, loopback-only n8n demo. Never import into the operator's n8n database.
import "dotenv/config";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  mkdirSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const test = process.argv.includes("--test");
assert.equal(process.env.DEMO, "true", "Use a local DEMO=true database");
const url = new URL(
  test ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL,
);
assert.equal(url.hostname, "127.0.0.1");
if (test) assert.ok(url.pathname.endsWith("_test"));
process.env.DATABASE_URL = url.href;
process.env.ALLOW_PAID = "false";
const { one, secret, hash, pool } = await import("../apps/api/db.ts");
const { work } = await import("../apps/api/leads.ts");
const { enrichOne } = await import("../apps/api/research.ts");
const { app } = await import("../apps/api/app.ts");
const { seed } = await import("../database/seed.ts");
await seed();
const email = "browser-" + secret().slice(0, 12) + "@example.test",
  password = secret();
const { register } = await import("../apps/api/auth.ts");
const { w } = test
  ? await register(email, password, "Browser demo", "Asia/Kolkata")
  : await one(
      "SELECT m.w FROM members m JOIN users u ON m.userId=u.id JOIN workspaces ws ON ws.id=m.w WHERE u.email='alex@example.test' AND m.role='owner' AND ws.demo=1",
    );
const fixtures = test
  ? await (await import("../tests/provider-fixtures.ts")).providerFixtures(w)
  : undefined;
const port = 4190,
  automationPort = 5690;
const base = "http://127.0.0.1:" + port;
const webhook = "http://127.0.0.1:" + automationPort;
const inbound = secret(),
  bearer = secret();
process.env.MACHINE_KEYS = JSON.stringify([
  { workspace: w, scope: "search", digest: hash(bearer) },
]);
process.env.N8N_INTERNAL_URL = webhook;
process.env.N8N_DISCOVERY_KEYS = JSON.stringify([
  { workspace: w, token: inbound },
]);
process.env.CI360_API_PORT = String(port);
execFileSync(process.execPath, ["n8n/prepare.mjs", "native", w]);
const folder = mkdtempSync(resolve(".local", "demo-"));
const globalRoot =
  process.platform === "win32"
    ? join(process.env.APPDATA, "npm", "node_modules")
    : execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
const cli = join(globalRoot, "n8n", "bin", "n8n");
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(path|systemroot|temp|tmp|home|userprofile|appdata|localappdata|comspec|pathext|windir)$/i.test(
        k,
      ),
    ),
  ),
  N8N_USER_FOLDER: folder,
  N8N_PORT: String(automationPort),
  N8N_LISTEN_ADDRESS: "127.0.0.1",
  N8N_HOST: "127.0.0.1",
  N8N_RUNNERS_BROKER_PORT: "5691",
  N8N_DIAGNOSTICS_ENABLED: "false",
  N8N_VERSION_NOTIFICATIONS_ENABLED: "false",
  N8N_TEMPLATES_ENABLED: "false",
  N8N_PERSONALIZATION_ENABLED: "false",
  N8N_ENCRYPTION_KEY: secret(),
  N8N_PUBLIC_API_DISABLED: "true",
  N8N_DISABLE_UI: "true",
};
const options = { env, cwd: folder, stdio: "inherit", windowsHide: true };
const wf = JSON.parse(
  readFileSync(join(".local", "n8n", "native-" + w, "discovery.json"), "utf8"),
);
wf.id = "Ci360LeadDemo001";
const credentials = wf.nodes.map((n, i) => {
  const ref = n.credentials.httpHeaderAuth;
  ref.id = i ? "Ci360Callback001" : "Ci360Inbound0001";
  return {
    ...ref,
    type: "httpHeaderAuth",
    data: i
      ? { name: "Authorization", value: "Bearer " + bearer }
      : { name: "X-Discovery-Key", value: inbound },
  };
});
const creds = join(folder, "auth.json"),
  flow = join(folder, "workflow.json");
writeFileSync(creds, JSON.stringify(credentials), { mode: 0o600 });
writeFileSync(flow, JSON.stringify([wf]));
try {
  execFileSync(
    process.execPath,
    [cli, "import:credentials", "--input=" + creds],
    options,
  );
} finally {
  unlinkSync(creds);
}
execFileSync(
  process.execPath,
  [cli, "import:workflow", "--input=" + flow],
  options,
);
execFileSync(
  process.execPath,
  [cli, "publish:workflow", "--id=" + wf.id],
  options,
);
const child = spawn(process.execPath, [cli, "start"], options);
const server = app.listen(port, "127.0.0.1");
let stopping = false;
process.on("SIGINT", () => {
  stopping = true;
});
process.on("SIGTERM", () => {
  stopping = true;
});
process.on("exit", () => child.kill());
try {
  await once(server, "listening");
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw Error("Isolated n8n exited");
    if (
      await fetch(webhook + "/healthz/readiness")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await wait(500);
  }
  await wait(1500);
  console.log("Demo dashboard", base);
  const worker = (async () => {
    while (!stopping && child.exitCode === null) {
      await work(w, undefined, fixtures?.transport);
      await enrichOne(w);
      await wait(750);
    }
  })();
  if (test) {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const login = await page.request.post(base + "/api/v1/auth/login", {
        headers: { "x-astra": "1" },
        data: { email, password },
      });
      assert.ok(login.ok());
      await page.goto(base);
      await page
        .getByLabel("Target customers")
        .fill("Packaging manufacturers in Ahmedabad");
      await page
        .getByRole("button", { name: /Google Cloud index.*n8n/ })
        .waitFor();
      const response = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          r.url().endsWith("/api/v1/discovery"),
      );
      await page.getByRole("button", { name: "Find sample leads" }).click();
      const r = await response;
      assert.equal(r.status(), 202, await r.text());
      const { runId } = await r.json();
      await page.waitForFunction(async (id) => {
        const res = await fetch("/api/v1/discovery/runs/" + id);
        return (await res.json()).run.status === "complete";
      }, runId);
      await page.getByRole("button", { name: "Refresh lead inbox" }).click();
      await page.getByRole("button", { name: /Riverpack Cartons/ }).waitFor();
      await page.getByRole("button", { name: /Lotus Boxes/ }).waitFor();
      const detail = await (
        await page.request.get(base + "/api/v1/discovery/runs/" + runId)
      ).json();
      assert.equal(detail.run.discovery.via, "n8n");
      assert.equal(detail.counts.new, 2);
      assert.deepEqual(fixtures.calls, { search: 2, page: 2, claude: 2 });
      console.log(
        "Verified provider requests (simulated responses)",
        fixtures.calls,
      );
      assert.deepEqual(detail.rows.map((r) => r.score).sort(), [70, 80]);
      mkdirSync("test-results", { recursive: true });
      await page.screenshot({
        path: "test-results/n8n-demo.png",
        fullPage: true,
      });
      console.log(
        "PASS browser → isolated n8n → worker → inbox (fictional provider data)",
        detail.counts,
      );
    } finally {
      await browser.close();
      stopping = true;
    }
  }
  await worker;
} finally {
  stopping = true;
  server.close();
  child.kill();
  await pool.end();
}
