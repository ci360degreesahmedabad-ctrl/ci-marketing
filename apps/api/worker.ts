import { rows, run } from "./db";
import { escalateOverdueEnquiries, processIntakeOutbox } from "./intake";
import { work } from "./leads";
import { writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { syncDue } from "./sync";

async function pollAdvertising() {
  while (true) {
    try {
      await syncDue();
    } catch {
      console.error("Check advertising connector configuration");
    }
    await wait(15000);
  }
}
import { enrichOne } from "./research";
async function pollResearch() {
  while (true) {
    try {
      for (const { id } of await rows("SELECT id FROM workspaces"))
        await enrichOne(id);
    } catch {
      console.error("Enquiry research cycle failed");
    }
    await wait(5000);
  }
}
void pollResearch();
void pollAdvertising();
while (true) {
  try {
    await writeFile("/tmp/astra-worker", String(Date.now())).catch(() => {});
    for (const { id, retentionDays } of await rows(
      "SELECT id,retentionDays FROM workspaces",
    )) {
      await work(id);
      await processIntakeOutbox(id);
      await escalateOverdueEnquiries(id);
      await run(
        "DELETE FROM audit WHERE w=? AND created<DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)",
        [id, retentionDays],
      );
    }
    await run("DELETE FROM sessions WHERE expires<UTC_TIMESTAMP()");
    await run("DELETE FROM tokens WHERE expires<UTC_TIMESTAMP()");
  } catch {
    console.error("Worker cycle failed, retrying");
  }
  await wait(15000);
}
