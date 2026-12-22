# Internal traffic exclusion (reporting)

**Raw data is kept.** Ingest (`/api/collect`) is unchanged. Exclusion is a reporting filter only.

## Rules
A session is **internal** when any of:
1. `sessions.country = 'PK'` (Pakistan — BankSheet founder/ops)
2. `sessions.id = 'smokesid1'` (literal smoke-test session id)
3. `sessions.id = 'muutdr4n98011b6g3'` (2026-10-05 browser smoke)
4. `sessions.id LIKE 'smoketest%'` (curl/ops smoke prefix)
5. `sessions.referrer` or `sessions.referrer_domain` contains `127.0.0.1` or `localhost`
6. **Site 3 only:** the visit came from a network that runs servers, not people (`BOT_ASNS` in `src/lib/session-filters.js`: Amazon, Google Cloud, Microsoft, Meta, hosting companies), or from Palo Alto Networks' scanners. Cloudflare, Fastly, Akamai and VPN networks still count, because real people come through them. Visits from before networks were recorded have no network and still count.

**Future smoke tests must use a session id starting `smoketest` or `smokesid`.**

## How it is applied
- **Dashboard APIs** (`overview`, `events`, `geo`, `flow`, `funnel`, `conversions`): `src/lib/session-filters.js` → `wantsExcludeInternal` / `buildInternalExclusion`.
  - Query `exclude_internal=1` forces exclusion.
  - Query `exclude_internal=0` includes internal rows.
  - **Default for `site_id=3` (BankSheet / getbanksheet.com): ON.**
  - Other sites: OFF unless `exclude_internal=1`.
- **Payments** made from an internal session are left out. A payment that matches no session always stays, so a real sale cannot vanish.
- **D1 views** (after migration `0008 + 0009 (`0009_exclude_smoke_session_ids.sql`)`):
  - `v_sessions_external`
  - `v_events_external`
  - `v_page_views_external`
  - The views do not apply rule 6; use the dashboard or the agent API when server traffic matters.

## Ad-hoc SQL (Monday briefs)
```sql
-- External-only events for site 3
SELECT e.*
FROM events e
INNER JOIN sessions s ON s.id = e.session_id
WHERE e.site_id = 3
  AND COALESCE(s.country, '') != 'PK'
  AND s.id != 'smokesid1'
  AND s.id != 'muutdr4n98011b6g3'
  AND s.id NOT LIKE 'smoketest%'
  AND COALESCE(s.referrer, '') NOT LIKE '%127.0.0.1%'
  AND COALESCE(s.referrer, '') NOT LIKE '%localhost%'
  AND COALESCE(s.referrer_domain, '') NOT LIKE '%127.0.0.1%'
  AND COALESCE(s.referrer_domain, '') NOT LIKE '%localhost%';
```

Or `SELECT * FROM v_events_external WHERE site_id = 3` once the view migration has run.
