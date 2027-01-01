// Run after the suites have stopped writing to an isolated MySQL test server.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import assert from "node:assert/strict";
if (
  process.env.GITHUB_ACTIONS !== "true" &&
  !process.argv.includes("--run") &&
  process.env.RUN_RESTORE_DRILL !== "true"
) {
  console.log(
    "Restore drill inactive locally. Use npm run restore:drill with an isolated test database.",
  );
  process.exit(0);
}
const url = new URL(process.env.TEST_DATABASE_URL);
const source = url.pathname.slice(1);
assert.equal(process.env.DATABASE_URL, url.href);
assert.equal(url.protocol, "mysql:");
assert.equal(url.hostname, "127.0.0.1");
assert.match(source, /^[a-zA-Z0-9_]+_test$/);
assert.notEqual(process.env.NODE_ENV, "production");
const dest = "ci360_restore_" + randomBytes(8).toString("hex") + "_test";
const cli = (bin, args, input) => {
  const path = process.env.MYSQL_BIN ? join(process.env.MYSQL_BIN, bin) : bin;
  const result = spawnSync(
    path,
    [
      "--no-defaults",
      "--protocol=TCP",
      "--host=127.0.0.1",
      "--port=" + (url.port || 3306),
      "--user=" + decodeURIComponent(url.username),
      "--default-character-set=utf8mb4",
      ...args,
    ],
    {
      windowsHide: true,
      env: { ...process.env, MYSQL_PWD: decodeURIComponent(url.password) },
      input,
      maxBuffer: 128 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw Error(
      bin +
        " failed during isolated restore, exit " +
        result.status +
        " " +
        (result.stderr.toString().match(/(?:ERROR |Error: )\d+/)?.[0] || ""),
    );
  return result.stdout;
};
const sql = (db, query) =>
  cli("mysql", ["--batch", "--skip-column-names", db], query).toString().trim();
const dump = (db, dataOnly = false) =>
  cli("mysqldump", [
    "--no-tablespaces",
    "--single-transaction",
    "--set-gtid-purged=OFF",
    "--skip-comments",
    "--hex-blob",
    "--order-by-primary",
    ...(dataOnly ? ["--no-create-info"] : []),
    db,
  ]);
const contents = dump(source);
assert(contents.length > 0);
sql(source, "CREATE DATABASE " + dest + " CHARACTER SET utf8mb4");
try {
  cli("mysql", ["--binary-mode", dest], contents);
  assert.equal(sql(dest, "SHOW TABLES"), sql(source, "SHOW TABLES"));
  assert(
    dump(source, true).equals(dump(dest, true)),
    "Restored row contents differ",
  );
  const checks = [
    "SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL",
    "SELECT COUNT(*) FROM enquiries e JOIN intake_events i ON e.w=i.w AND i.enquiryId=e.id",
    "SELECT COUNT(*) FROM payment_receipts r JOIN draft_invoices i ON i.w=r.w AND i.id=r.invoiceId WHERE i.status='paid'",
    "SELECT COUNT(*) FROM suppressions",
    "SELECT COUNT(*) FROM consent_history WHERE status='granted'",
    "SELECT COUNT(*) FROM members WHERE role='owner'",
  ];
  for (const query of checks) {
    const restored = sql(dest, query);
    assert(Number(restored) > 0, "Restore is missing required test records");
    assert.equal(restored, sql(source, query));
  }
  console.log(
    "Fresh MySQL restore verified against all tables and rows, including receipts, suppression and workspace links.",
  );
} finally {
  sql(source, "DROP DATABASE " + dest);
}
