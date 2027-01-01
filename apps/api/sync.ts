import { randomUUID } from "node:crypto";
import { check, scope, tx, demo, type Row } from "./db";
import { reconcileConnector } from "./adapters";
import { fetchLeads, providerSettings, type Provider } from "./providers";

export async function checkBinding(p: Provider) {
  const s = scope(p.workspace);
  check(
    await s.first(
      "SELECT id FROM connector_form_maps WHERE w=? AND connector=? AND externalFormId=? AND active=1",
      [p.connector, p.form],
    ),
    "Form mapping missing",
    422,
  );
  check(
    await s.first(
      "SELECT id FROM connector_accounts WHERE w=? AND connector=? AND status='active'",
      [p.connector],
    ),
    "Inactive connector",
    409,
  );
}

// A connector owns one watermark. A complete window for ALL its forms must
// persist before advancing. A partial failure retries the same stable event IDs.
export async function syncGroup(
  group: Provider[],
  send: typeof fetch = fetch,
  now = Date.now(),
) {
  const p = group[0];
  check(
    p &&
      group.every(
        (item) =>
          item.workspace === p.workspace && item.connector === p.connector,
      ),
    "Invalid sync group",
    422,
  );
  const s = scope(p.workspace),
    lease = randomUUID();
  const claimed = await tx(async (db) => {
    const sc = scope(p.workspace, db);
    const row = await sc.first(
      "SELECT id FROM connector_accounts WHERE w=? AND connector=? AND status='active' AND (nextSyncAt IS NULL OR nextSyncAt<=UTC_TIMESTAMP()) FOR UPDATE SKIP LOCKED",
      [p.connector],
    );
    if (!row) return false;
    await sc.update("connector_accounts", row.id, {
      syncLease: lease,
      nextSyncAt: new Date(Date.now() + 600000),
    });
    return true;
  });
  if (!claimed) return;
  try {
    for (const form of group) await checkBinding(form);
    let catchingUp = false;
    const result = await reconcileConnector(
      p.workspace,
      p.connector,
      async (cursor) => {
        const previous = cursor ? Date.parse(cursor) : now - 86400000;
        check(
          Number.isFinite(previous) && previous <= now,
          "Invalid watermark",
          422,
        );
        const start = previous - 300000,
          end = Math.min(now, previous + 86400000);
        catchingUp = end < now;
        const items: Row[] = [];
        for (const form of group)
          items.push(...(await fetchLeads(form, start, end, send)));
        return { items, nextCursor: new Date(end).toISOString() };
      },
      lease,
    );
    await s.exec(
      "UPDATE connector_accounts SET syncLease=NULL,syncErrors=0,nextSyncAt=DATE_ADD(UTC_TIMESTAMP(),INTERVAL " +
        (catchingUp ? 15 : 900) +
        " SECOND) WHERE w=? AND connector=? AND syncLease=?",
      [p.connector, lease],
    );
    return result;
  } catch {
    await s.exec(
      "UPDATE connector_accounts SET syncLease=NULL,lastErrorAt=UTC_TIMESTAMP(),healthMessage='Sync failed. Check provider access, mapping and payload.',nextSyncAt=TIMESTAMPADD(SECOND,LEAST(3600,60*POW(2,LEAST(syncErrors,6))),UTC_TIMESTAMP()),syncErrors=syncErrors+1 WHERE w=? AND connector=? AND syncLease=? AND status='active'",
      [p.connector, lease],
    );
    return { failed: true };
  }
}
export async function syncDue() {
  if (demo || process.env.AD_SYNC_ENABLED !== "true") return;
  const groups = new Map<string, Provider[]>();
  for (const item of providerSettings()) {
    const key = item.workspace + "/" + item.connector;
    const group = groups.get(key) || [];
    group.push(item);
    groups.set(key, group);
  }
  check(groups.size, "No provider accounts configured", 422);
  for (const group of groups.values()) {
    try {
      const result = await syncGroup(group);
      if (result && ("failed" in result || result.paused))
        console.error("Advertising sync needs attention", group[0].connector);
    } catch {
      console.error("Advertising sync unavailable", group[0].connector);
    }
  }
}
