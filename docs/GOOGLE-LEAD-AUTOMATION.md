# CI360Degrees Google Lead Discovery, n8n & Ads Automation (D1)

Dated proof & operator guide for Phase **D1** (`docs/CI360-SAAS-MASTER-PROMPT.md`).

## 1. Three Owner Starting Points

| Dashboard Action | Source of Records | Pipeline |
|---|---|---|
| **Find new customers → Google Cloud index** | Licensed business directory, trade association feed, or client catalog (`data_sources` / `source_records`) | Search workspace index (cap 10 records, one approved URL per company), check source license before fetch, visit approved HTTPS pages, extract evidence via Claude, compute deterministic server score (0–100), place in Review |
| **Research approved URLs** | Up to 6 exact public HTTPS pages supplied by the workspace owner | Same approved-host, robots.txt, and evidence verification pipeline |
| **Connect Google Ads lead forms** | Native Google Ads lead form webhook (`POST /webhooks/google-ads/:bindingId`) | Validates per-binding `google_key` and lossless string `form_id`, isolates `is_test:true` to `google_ads_test_receipts`, blocks live intake in demo mode |

### Retired Legacy Path
- The legacy Antigravity `google_search` crawling-seed path (`discoverPages` / `approvedResults` / `google: true`) has been **permanently retired** per Google Maps Platform and Gemini grounding terms.
- Any `POST /api/v1/discovery` call with `google: true` fails with `422` and an actionable migration message. Any previously queued legacy `google: true` job fails with `410`.

## 2. Start the local dashboard with isolated n8n

Use Node 24, a running local MySQL server, a demo-only database on 127.0.0.1 and a global npm install of n8n (tested with 2.44.4). Set DATABASE_URL and DEMO=true in the ignored .env. Run these commands from the project root.

```powershell
npm.cmd ci
npm.cmd run migrate
npm.cmd run build
npm.cmd run demo:discovery
```

Open [the demo](http://127.0.0.1:4190), select **Explore demo**, then choose **Google Cloud index · n8n** and search for packaging manufacturers in Ahmedabad. The sample names are Riverpack Cartons and Lotus Boxes. Run the search again to see duplicate counts. Expand the processed-record summary to review the outcome of each row. Try an unrelated industry and city for a zero-result run.

This launcher creates an isolated n8n folder inside ignored .local, imports throwaway header credentials, publishes only the discovery workflow on loopback port 5690 and starts a worker for the demo owner. Reserve ports 4190, 5690 and 5691. Stop the launcher with Ctrl+C. Do not run a second worker on the same database. The regular local:up command relies on an already configured n8n instance.

### Browser test and provider boundaries

For verification set both TEST_DATABASE_URL and DATABASE_URL to the same disposable loopback database ending in _test, migrate it, build and install Playwright Chromium. Run `npm run test:n8n`. The test creates a fresh workspace, drives Chromium through the real published n8n webhook and checks the worker, database and both inbox rows. It exercises Google and Anthropic request serialization and response parsing with injected replies, synthetic site text and no paid calls. Google authentication, external site availability and actual Claude accuracy require separate provider validation. The ordinary suite covers the callback contract using a local stub.

### Reproducible local verification (`npm run test:lead-discovery`)

Run against a disposable `_test` MySQL schema with `DEMO=true`:

```powershell
npm.cmd run test:lead-discovery
```

### Verified 6-Row Paginated Search Reconciliation (2 pages of 3 via n8n callback)

| Row | Condition | Observed Outcome | Score |
|---|---|---|---|
| A | Riverpack Cartons (`riverpack.example`) with sector, Ahmedabad, and `sales@riverpack.example` | `new` (Review) | **80** (`30+20+20+10+0`, high fit, intent unknown) |
| B | Same verified company & domain as A from another source record | `duplicate` (linked to A, 0 extra extraction) | 0 |
| C | Lotus Boxes (`lotusboxes.example`) with sector, Ahmedabad, identity only | `new` (Review) | **70** (`30+20+20+0+0`, needs review, no contact) |
| D | License revoked after indexing (`licenseStatus='revoked'`) | `blocked` (stopped before any page fetch) | 0 |
| E | Approved page unavailable after bounded retries | `fetch_failed` (`retryable: true`) | 0 |
| F | Fabricated email returned by AI with no supported evidence | `quarantined` | 0 |

- **Run status:** `partial` · **Matched:** 6 · **New:** 2 · **Duplicate:** 1 · **Blocked:** 1 · **Fetch failed:** 1 · **Quarantined:** 1
- **Idempotency:** Same `Idempotency-Key` + same request returns the original `runId` (`duplicate: true`); same key with changed filters returns `409`. Replaying `POST /automation/discover` returns `duplicate: true` with zero extra jobs.
- **Zero-result brief:** Searching for an unrelated industry/city (`Aerospace turbines in Reykjavik`) returns `status: complete`, `matched: 0`, and zero extraction calls.
- **Source sync (`POST /automation/source-batches`, `n8n/source-sync.json`):** 51-row sync across 2 batches (50 + 1) inserts 51 rows; exact replay returns `duplicate: true`; reused `batchId` with different payload returns `409`; second sync updates 1 changed row and inserts 1 new row.
- **Google Ads native webhook (`POST /webhooks/google-ads/:bindingId`):** Wrong `google_key` returns `401`; sending `is_test: true` (`lead_id: "fixture-lead-001"`, `form_id: 123456`) twice returns `200 {}` with **1 test receipt**, **0 real enquiries**, and **0 outreach**; live `is_test: false` is blocked (`403`) in demo mode.

## 3. Configure licensed Google discovery

1. Use a dedicated non-demo workspace in an authorized environment. Create a source under Dashboard → Manage business sources. Enter the supplier, license reference and exact approved hosts. Keep domains in the server ALLOWED_HOSTS list as well. The owner can import the sample column layout with UTC timestamps using plain comma-separated values without embedded commas. Rows outside the approved hosts remain excluded.
2. Export the NDJSON from the dashboard. Import it using the [Google structured data guide](https://docs.cloud.google.com/generative-ai-app-builder/docs/prepare-data) into a dedicated search app. Preserve the exported document UUID as the Google document ID and make structData.revision retrievable. Configure company and industry for search and city, country and industry for exact filtering. Refresh the index after supplier changes. There is no automatic Google indexing job. Stale, unapproved and foreign records cannot supply crawl URLs.
3. Set GOOGLE_SEARCH_BINDINGS on both API and worker using the following JSON shape. Replace all placeholders. Use [Google Application Default Credentials](https://docs.cloud.google.com/docs/authentication/application-default-credentials) with search access in the worker. With containers provide a workload identity or a read-only mounted credential file outside the repository. The [Google search API](https://docs.cloud.google.com/generative-ai-app-builder/docs/reference/rest/v1/projects.locations.collections.engines.servingConfigs/search) searches the selected corpus. It does not collect Google Maps listings.

```json
[{"workspace":"WORKSPACE_UUID","connectionId":"SOURCE_UUID","servingConfig":"projects/PROJECT_ID/locations/global/collections/default_collection/engines/APP_ID/servingConfigs/CONFIG_ID"}]
```

4. Set CLAUDE_MODEL, CLAUDE_KEY, MAX_AI_CALLS, ALLOWED_HOSTS and an approved budget before switching ALLOW_PAID on. The [Anthropic Messages API](https://platform.claude.com/docs/en/api/messages/create) receives a bounded excerpt and target brief. Check provider quotas independently. Turn paid use off, revoke keys and remove the server binding to disconnect. Revoke a source with POST /api/v1/data-sources/:id/revoke. Remove retained data and index documents per contract.
5. Follow [n8n setup](dashboard-workflow.md) for discovery credentials and URLs. Use `node n8n/prepare.mjs native WORKSPACE_UUID` or the docker target. CI360_API_PORT overrides the native callback port. Templates are inactive. A separate source-sync workflow accepts a bounded supplier response containing a rows array. Supply the licensed feed URL, read-only supplier credential and connection ID. The API machine key for this workflow needs scope sources, workspace, connectionId and the SHA-256 digest of a unique bearer. Test the 50-row batches before enabling a schedule. Paginated external feeds need supplier-specific cursor handling.
6. Test one authorized company before scaling. Check the actual Google result, the allowed website, a source quotation, dashboard score, duplicate on replay and provider usage. No marketing consent is inferred from public company information. The explicit intent filter excludes all records without verified intent. This version does not infer purchase intent.
7. Google Ads intake is separate. Use the authenticated owner endpoint POST /api/v1/google-ads/bindings to obtain the callback path and one-time key. Use a test-only binding for local checks. Keep live website and advertising callbacks disconnected until independently authorized.

### Existing local runtime commands

### Start, Status, and Stop Commands
```powershell
npm.cmd run doctor        # Check Node, .env, dist/, API /health, and n8n /healthz
npm.cmd run local:up      # Run migrations, start API + worker on http://127.0.0.1:4180
npm.cmd run local:status  # Inspect health and URLs
npm.cmd run local:down    # Stop managed local API and worker processes
```

### Generating Isolated n8n Workflows
```powershell
node n8n/prepare.mjs native <WORKSPACE_UUID>
node n8n/prepare.mjs docker <WORKSPACE_UUID>
```
Generates 6 inactive templates into `.local/n8n/<target>-<workspace>/`:
`search.json`, `delivery.json`, `events.json`, `sellbird-feed.json`, `discovery.json`, `source-sync.json`.
