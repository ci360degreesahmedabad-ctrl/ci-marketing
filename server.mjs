// Entry file for hosts that start one plain JavaScript file, such as Hostinger.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { register } from "tsx/esm/api";
process.chdir(import.meta.dirname);
// A site with a super admin holds real data, so leftover demo settings must
// never open it to visitors.
if (process.env.SUPER_ADMIN_EMAIL?.trim()) {
  if (process.env.DEMO === "true")
    console.log("Super admin set, so demo mode stays off.");
  process.env.DEMO = "false";
  process.env.NODE_ENV = "production";
  process.env.WORKER_IN_APP ||= "true";
}
if (process.env.SETUP_ON_START === "true") {
  const prisma = createRequire(import.meta.url).resolve(
    "prisma/build/index.js",
  );
  const steps = [
    [prisma, "migrate", "deploy", "--schema", "database/schema.prisma"],
    // Seeding skips accounts that already exist and only ever runs for a demo.
    ...(process.env.DEMO === "true"
      ? [["--import", "tsx", "database/seed.ts"]]
      : []),
  ];
  for (const args of steps)
    if (spawnSync(process.execPath, args, { stdio: "inherit" }).status !== 0)
      throw Error("Setup failed: " + args.slice(-1));
}
register();
await import("./apps/api/server.ts");
