# CI360Degrees Marketing Automation release checklist

## Before rollout

1. Run the branch checks, including the MySQL restore drill. Verify the exact proposed release SHA. Keep the existing release workflow manual. It produces a draft and cannot deploy a server.
2. Take an encrypted backup and restore a copy on a separate MySQL server with outbound traffic blocked. Check tenant counts, open invoices, receipt allocations, permissions and pending deliveries. Record the recovery time against your own service target. A successful test database drill alone cannot establish production recovery time.
3. Pause campaign dispatch, intake and workers for the upgrade. Run `npm run migrate` before starting the new API. Keep `AD_SYNC_ENABLED=false`, `DELIVERY_ENABLED=false` and paid AI off until the corresponding external access has been verified. Use one worker mode, separate or embedded.
4. Review every legacy invoice with status `needs_review` against the finance ledger, including earlier payments without billing approval or in another currency. Preserve receipts. Correct discrepancies in an audited finance process before resuming billing. Rebuild historical snapshots marked `requires_regeneration` and get fresh share approval. Retire previously downloaded copies.
5. Smoke-test a synthetic lead in a staging workspace. Confirm one record after replay, one assigned owner, no marketing approval without an opt-in, and no send following withdrawal. Exercise a partial payment and a report window containing no activity. Deploy only to an authorized target with TLS, a worker, monitoring, secrets and an operator-approved rollback.
6. On failure, disable the worker, stop new writes and drain callbacks. Revert API and worker together. Use the tested pre-upgrade backup if data rollback is necessary. Preserve and reconcile any intervening writes, external receipts and withdrawals. Invalidate restored sessions and tokens before reopening access. Never enable campaigns on a recovered copy until pending sends have been reconciled.

## Billing and reports

The owner must approve the draft before recording receipts. POST /api/v1/invoices/{id}/receipts accepts a unique receiptKey, positive amount with at most two decimal places, matching currency and UTC receivedAt. Retry the same payload unchanged. A reused key with different details or an excess payment returns 409. The states are approved_for_billing, partially_paid and paid. The database serializes competing payments.

GET /api/v1/reports/attribution and GET /api/v1/reports/export accept periodStart and periodEnd together as YYYY-MM-DD. Both calendar dates are included in UTC. Without dates, totals cover all time. POST /api/v1/reports/snapshots requires both dates. The source and enquiry metrics use occurredAt, imported candidates use creation date, meetings use scheduledAt, signed quotes use signedAt, invoices use creation date and receipts use receivedAt. The summary reflects current record states at freeze time. Combined amounts are withheld for mixed currencies. The source breakdown counts enquiry sources. It does not calculate multi-touch revenue credit.

## Marketing permission

Use the owner-only Marketing permission control on a campaign or POST /api/v1/contacts/{id}/marketing-consent. Supply channel (email, whatsapp or linkedin), exact current recipient, status (granted or withdrawn) and evidenceRef (6 to 180 characters). Store a pointer to dated evidence that identifies the consenting person, brand, channel, purpose and notice version. Never enter a password, access token or message text. A channel permission cannot override a suppression, objection or stopped contact. A phone enquiry alone does not grant WhatsApp consent. Keep any provider-level template, regional and sender restrictions enforced in the approved relay.

## Provider access and verification

Use dedicated, authorized accounts. In the client workspace create the corresponding connector and map each numeric external form ID to a service and purpose. Store AD_CONNECTIONS as a JSON array in the worker secret store. The verification command needs the same configuration and database access. Never commit an actual value. Use the provider's currently supported version for your app.

Each object requires workspace (workspace UUID), form (numeric ID string), connector and version. Supply the following additional string fields.

| Connector | Credentials and mapping | Provider guide |
| --- | --- | --- |
| google_ads | customer (digits), optional manager (digits), developerToken, clientId, clientSecret and refreshToken. Use a v-number API version. | [Google lead submissions](https://developers.google.com/google-ads/api/fields/v25/lead_form_submission_data) |
| meta_lead_ads | pageToken for the form's page with permission to read lead and ad fields. Use a Graph version such as v24.0 when supported. | [Meta lead retrieval](https://developers.facebook.com/docs/marketing-api/guides/lead-ads/retrieving/) |
| linkedin_lead_sync | account (sponsored account digits), accessToken, formVersion and questions. Map question IDs to email, full_name, company_name or phone in a JSON object. Version uses YYYYMM. | [LinkedIn Lead Sync](https://learn.microsoft.com/en-us/linkedin/marketing/lead-sync/leadsync) |

Use one source account per connector per workspace and only one workspace per source form. Keep the provider account binding stable. Before changing a form or account, pause sync, reconcile the prior cursor, then backfill new sources using a reviewed import. Rotate tokens in the secret store and restart the worker. Reconnect paused accounts under Enquiries. Webhook credentials and provider read credentials are separate. Use a trusted gateway for incoming webhooks. Do not forward provider secrets in payloads.

1. In an isolated, authorized non-demo environment set VERIFY_AD_ACCESS=true for one process and run `npm run providers:verify`. This performs read requests and mapping checks without storing fetched leads or logging their details. It fails on missing credentials, missing mappings, denied access or no sample in the preceding day. Provide a consented sample eligible for the selected provider endpoint. Review form field mappings in staging before enabling sync. Repeat for every account and after token rotation.
2. Enable AD_SYNC_ENABLED=true only for verified accounts. Restart the worker and check connector timestamps, error counters and the lead history. The first scan covers a day plus five minutes. Later scans overlap by five minutes every 15 minutes, with day-sized recovery windows. Failed batches retain their cursor. Replays are deduplicated per workspace and connector. Verify caught-up totals against each source and alert on stale sync, quarantine, paused credentials or recurring failures.
3. Authorization failures pause that connector. Other failures back off to an hour. Each fetch is capped at 20 pages and 2,000 leads per form window. A larger backlog or malformed row requires operator review and backfill before advancing. To stop polling, disable the flag and restart the worker. Provider polling never assumes marketing opt-in.

## Restore drill

GitHub Actions runs the drill after npm test via posttest. Locally use `npm run restore:drill` after the tests with the same DATABASE_URL and TEST_DATABASE_URL, limited to a disposable 127.0.0.1 MySQL database ending in _test. Install the matching mysql and mysqldump clients on PATH or supply MYSQL_BIN. Allow creation and removal of temporary ci360_restore_*_test databases on this dedicated test server only. The drill dumps the populated schema into memory, restores a fresh random database, compares every table and row, checks migration, membership, suppression, consent, intake and payment links, and removes only its temporary database. No production credentials or real records belong on this server.
