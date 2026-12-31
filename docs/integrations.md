# Connecting services

Use a dedicated environment with real data only after testing. Store configuration in an external secret store. The server uses environment variables. Recreate API and worker after changes. Keep live features disabled in demo and CI.

## Accounts

Email is optional. Without it, see Super admin in the [README](../README.md).

Configure ACCOUNT_RELAY with your trusted HTTPS notification endpoint and ACCOUNT_KEY with its bearer secret. Accept JSON with email, kind (verify, reset, invite) and token. Deliver only to the supplied mailbox, never log the token, and return 2xx after accepting. Users enter the 30-minute verification or reset code under Confirm code. Invited users sign in with the invitation code within 48 hours using the matching verified account. New users first create and verify an account. A delivery outage may require a new code or invite.

## Research

Set CLAUDE_KEY and CLAUDE_MODEL for an authorized Anthropic Messages API project. Configure ALLOWED_HOSTS as comma-separated exact lower-case domain names, without spaces, after obtaining permission to read the pages. Enable ALLOW_PAID=true only once a budget is approved. MAX_AI_CALLS is the per-workspace UTC daily request limit. Also configure a spend limit with the provider. Enter exact approved HTTPS pages under AI leads. The worker checks DNS and robots rules, restricts same-origin redirects, bounds response sizes and deadlines, and validates returned facts against page text. Review identity, ownership and conflicts before using results. Repeated domains are skipped to preserve manual edits. Auto-add is off by default. Leads without valid evidence are dropped. A failed source is tried up to three times while finished sources are kept, so a retry does not pay for them again. After the last try, or once the daily AI limit is reached, the run completes with the sources that worked and names the problem under Run history. It fails only when no source worked. Inspect runs and the jobs table for failed leases. After correcting the cause, schedule the next day or requeue only the failed workspace job using a controlled maintenance transaction.

## Orchestration

Run `docker compose --profile automation up -d`. Open the local n8n editor at http://127.0.0.1:5678. Import n8n/search.json, delivery.json and events.json. All are inactive. Use a different high-entropy bearer secret for each workspace and scope (search, delivery, events). Generate each with a password manager. Put the raw value in the corresponding n8n Header Auth credential as Authorization with the Bearer prefix. Store only the SHA-256 hex digest of the raw secret in MACHINE_KEYS, a JSON array of objects shaped like the following.

```json
[{"workspace":"WORKSPACE_UUID","scope":"search","digest":"SHA256_HEX_OF_RAW_SECRET"}]
```

Use the workspace ID returned by GET /api/v1/workspaces. Bind a separate provider header credential to the inbound n8n webhook. Verify the upstream signature in the provider gateway before forwarding. Use HTTPS outside the Compose network. Send stable provider event IDs. Keep webhook payload retention disabled and never include message text. Search and delivery checks run every 15 minutes when activated. Test on staging before enabling schedules.

## Outreach

Owners verify business contacts, generate drafts, edit and approve channels independently. Without a provider, approved steps become manual tasks. Copy a message, open the verified profile or Outlook and explicitly confirm only after sending. Full automatic delivery requires DELIVERY_ENABLED=true, DELIVERY_URL (trusted HTTPS relay), DELIVERY_KEY (bearer credential) and VERIFIED_SENDER (exact verified mailbox). Enter that address as the email sender in the draft dialog. LinkedIn also requires approved messaging API access and LINKEDIN_APPROVED=true. Never supply browser cookies.

The relay must deduplicate the Idempotency-Key header, enforce sender, tenant and recipient authorization, and protect message content. It receives attemptId, campaignId, contactId, recipient, channel, sender, subject and body. Return a JSON state of sent with a receipt only for confirmed delivery, failed for a definitive rejection, or uncertain if pending. Ambiguous attempts never automatically retry. A due campaign whose contact opted out, changed or was archived after approval is stopped, and the next one is sent instead. Use POST /outreach/event with eventKey, contactId, attemptId, kind (delivered or failed) and provider receipt to reconcile. Reply, bounce and opt-out events use replied, bounced or opted out plus contactId and eventKey. Record suppression before importing previously opted-out contacts. Automated checks use 09:00–18:00 workspace time, 20 attempts per rolling hour and one step per tick. The follow-up waits three days from confirmation and the close waits four more.

No live provider, user mailbox, scheduler activation or hosting deployment is included. A production rollout also needs TLS, isolated credentials, a configured sender gateway, tested restoration, and operational monitoring.
