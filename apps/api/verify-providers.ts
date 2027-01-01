import { demo, pool, check } from "./db";
import { providerSettings, fetchLeads } from "./providers";
import { checkBinding } from "./sync";
try {
  check(
    !demo && process.env.VERIFY_AD_ACCESS === "true",
    "Read-only verification requires explicit activation",
    403,
  );
  const list = providerSettings();
  check(list.length, "No accounts", 422);
  for (const p of list) {
    try {
      await checkBinding(p);
      const now = Date.now();
      const leads = await fetchLeads(p, now - 86400000, now);
      console.log(
        p.connector,
        leads.length ? "provider returned a sample" : "access only, no sample",
      );
      if (!leads.length) process.exitCode = 1;
    } catch {
      console.error(p.connector, "access or mapping check failed");
      process.exitCode = 1;
    }
  }
} catch {
  console.error("Check AD_CONNECTIONS, DEMO=false and VERIFY_AD_ACCESS=true");
  process.exitCode = 1;
} finally {
  await pool.end();
}
