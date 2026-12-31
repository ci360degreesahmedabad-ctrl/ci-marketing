import { defineConfig } from "@playwright/test";
import "dotenv/config";
const port = Number(process.env.E2E_PORT || 4182);
export default defineConfig({
  testDir: "tests",
  testMatch: "**/*.spec.ts",
  workers: 1,
  timeout: 120000,
  use: { baseURL: "http://127.0.0.1:" + port },
  globalSetup: "./tests/setup.ts",
});
