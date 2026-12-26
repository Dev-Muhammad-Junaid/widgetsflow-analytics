# Paid ads in the dashboard: plan

Status: **plan only, nothing built.** Written 2026-12-19 against `main` plus the Reports feature in draft PR #38 (branch `reports-tab`). Migration numbers below assume #38 lands first (it takes `0019_reports.sql` / Migration 29).

Goal: each product shows what its ads cost next to what they brought in (bookings, payments, key events, installs), with CPA and ROAS, and Grok Bot can read the same numbers from `GET /api/agent/ads?days=`.

This repo is public. Account IDs, customer IDs, org IDs, budgets and real figures never go in committed files. They live in D1 (`app_settings`, encrypted where secret) and are entered in Settings by Junaid.

---

## 0. What already exists and what this plan reuses

| Piece | Where | How ads use it |
|---|---|---|
| Google OAuth client (id/secret in `app_settings`), per-user GA4 refresh token | `src/lib/gsc.js`, `src/lib/ga4.js`, `ga4_connections` | Google Ads cost comes **through GA4 first** (no new OAuth); the Google Ads API later adds one scope to the same client |
| GA4 property per site, daily sync with backfill window | `ga4_site_links`, `src/lib/ga4-sync.js` | One more GA4 report per site: by campaign, with ad cost and key events |
| App Store Connect: installs and proceeds per app per day | `app_links`, `app_daily`, `app_proceeds`, `src/lib/app-store.js` | Apple Ads installs and spend are joined to these by `site_id` + `date` |
| ES256 JWT signing | `src/lib/jwt.js` (`signEs256`) | Apple Ads client secret is an ES256 JWT, same helper |
| Encrypted secrets at rest | `src/lib/crypto.js`, `app_settings` | Apple Ads private key, Google Ads developer token, Meta token |
| Provider budgets, retries, cooldowns | `src/lib/rate-limit.js` (`PROVIDERS`, `fetchWithLimits`) | New providers `google_ads`, `apple_ads`, `meta` |
| Cron schedules (shared, the account has few slots) | `cron-routes.js`, `wrangler.jsonc` | **No new cron.** Ads routes join the existing 05:45 and 17:30 schedules |
| UTM on sessions, Stripe conversions and Cal.com bookings | `sessions`, `conversions`, `cal_bookings` (all have `utm_source/medium/campaign`) | Results per campaign for everything, including UTM-only channels |
| Channel grouping, Paid beats everything | `src/lib/channels.js` (`PAID_MEDIUMS`) | Paid traffic is already its own channel when UTMs are right |
| Agent API, per-site tokens, read/write scopes | `src/pages/api/agent/*`, `withAgentToken`, `agent_tokens.scopes` (#38) | New `/api/agent/ads`; manual spend entry uses the write scope |
| Reports and fix list | `reports`, `findings` (#38) | Grok Bot can post a weekly "ads check" report with findings (e.g. "campaign X spent with 0 conversions") |

---

## 1. One data model for every platform

Every platform writes the same two tables, so the UI, CPA/ROAS math and the agent endpoint are written once. New file `d1/migrations/0020_ads.sql`, mirrored as Migration 30 in `src/lib/migrations.js`.

```sql
-- One row per ad account connected (Google Ads customer, Apple Ads org, Meta ad account, or 'manual').
CREATE TABLE IF NOT EXISTS ad_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  provider TEXT NOT NULL,            -- 'google_ads' | 'apple_ads' | 'meta' | 'manual'
  account_ref TEXT NOT NULL,         -- customer id / org id / act_… (stored, never committed)
  name TEXT,
  currency TEXT,                     -- the account's billing currency
  via TEXT,                          -- 'ga4' | 'api' (Google: where cost comes from)
  status TEXT DEFAULT 'active',
  last_sync_at TEXT, sync_started_at TEXT, last_error TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE (provider, account_ref),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Which product a campaign belongs to. Filled automatically where possible
-- (Apple: adamId → app_links.app_ref; Google via GA4: the GA4 property's site),
-- otherwise by a rule on the campaign name, or by hand in Settings.
CREATE TABLE IF NOT EXISTS ad_campaigns (
  account_id INTEGER NOT NULL,
  campaign_ref TEXT NOT NULL,        -- platform campaign id, or the utm_campaign for manual
  name TEXT,
  site_id INTEGER,                   -- NULL = not mapped yet (shown as "Unassigned")
  status TEXT,                       -- platform status: ENABLED, PAUSED, …
  start_date TEXT,
  mapped_by TEXT,                    -- 'auto' | 'rule' | 'user'
  utm_campaign TEXT,                 -- the utm_campaign value its URLs carry, to join tracker results
  PRIMARY KEY (account_id, campaign_ref),
  FOREIGN KEY (account_id) REFERENCES ad_accounts(id) ON DELETE CASCADE,
  FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE SET NULL
);

-- Daily cost and platform-reported results per campaign. Money in micros (integer).
CREATE TABLE IF NOT EXISTS ad_daily (
  account_id INTEGER NOT NULL,
  campaign_ref TEXT NOT NULL,
  date TEXT NOT NULL,
  site_id INTEGER,                   -- denormalised from ad_campaigns for fast per-site reads
  cost_micros INTEGER DEFAULT 0,
  currency TEXT,
  impressions INTEGER DEFAULT 0,
  clicks INTEGER DEFAULT 0,          -- Apple: taps
  conversions REAL DEFAULT 0,        -- what the platform counts: GA4 key events (Google), installs (Apple), CAPI events (Meta)
  conversion_value REAL DEFAULT 0,   -- GA4 purchase revenue / Meta value, if any
  installs INTEGER,                  -- Apple only: total installs (tap + view-through)
  PRIMARY KEY (account_id, campaign_ref, date)
);
CREATE INDEX IF NOT EXISTS idx_ad_daily_site_date ON ad_daily(site_id, date);

-- Apple keyword detail (Google keyword detail only if the Google Ads API phase happens).
CREATE TABLE IF NOT EXISTS ad_daily_keywords (
  account_id INTEGER NOT NULL,
  campaign_ref TEXT NOT NULL,
  date TEXT NOT NULL,
  keyword TEXT NOT NULL,
  match_type TEXT,
  site_id INTEGER,
  cost_micros INTEGER DEFAULT 0,
  impressions INTEGER DEFAULT 0,
  clicks INTEGER DEFAULT 0,
  installs INTEGER DEFAULT 0,
  PRIMARY KEY (account_id, campaign_ref, date, keyword, match_type)
);
CREATE INDEX IF NOT EXISTS idx_ad_kw_site_date ON ad_daily_keywords(site_id, date);
```

Rules:

- **Results come from our own data first**, platform numbers second. For a website product the "results" column is Cal.com bookings and Stripe payments from `cal_bookings` / `conversions` with `utm_medium` in the paid list, matched to the campaign by `utm_campaign`. Platform conversions (`ad_daily.conversions`) are shown beside them as "Platform says", so a gap between the two is visible instead of hidden.
- **Currency**: cost is stored in the ad account's currency. CPA is shown in that currency. ROAS is only computed when revenue (Stripe `conversions.currency`, App Store `app_proceeds.currency`) is in the same currency; otherwise the UI shows both amounts and "ROAS needs one currency". No FX conversion in v1.
- **Retention**: 400 days of `ad_daily` (year-over-year for a seasonal agency), 90 days of keywords (same as GA4).
- Re-syncing a date replaces it (`INSERT … ON CONFLICT DO UPDATE`), because platforms restate the last few days (invalid clicks, late conversions). Each sync re-reads the **last 7 days** plus anything never synced.

---

## 2. Google Ads (agency services on widgetsflow.com first, products later)

### 2a. Recommended route: cost through GA4 (no developer token)

When a Google Ads account is **linked to the GA4 property** (GA4 Admin → Product links → Google Ads) with **auto-tagging on**, the GA4 Data API returns Google Ads cost per campaign: metrics `advertiserAdCost`, `advertiserAdClicks`, `advertiserAdImpressions` together with `keyEvents` and `purchaseRevenue`, by `sessionGoogleAdsCampaignId` / `sessionGoogleAdsCampaignName` and `date`. That gives spend, clicks, impressions and **GA4 conversions** in one call, with the GA4 refresh token the dashboard already holds. Nothing new to apply for, no new secret, and conversions are GA4's key events as agreed (no Google Ads pixel).

Build:

- `fetchGa4Reports()` gets a fifth report, `ads`, only for sites whose GA4 property has a Google Ads link (cheap check: run it; an empty result means no link). Dimensions `date, sessionGoogleAdsCampaignId, sessionGoogleAdsCampaignName`; metrics `advertiserAdCost, advertiserAdClicks, advertiserAdImpressions, keyEvents, purchaseRevenue`. Verify the dimension/metric pair with the Data API `checkCompatibility` call during the build; if GA4 rejects the pairing, fall back to `sessionCampaignName` + `sessionSource = google` / `sessionMedium = cpc`.
- Rows land in `ad_daily` under an `ad_accounts` row with `provider = 'google_ads', via = 'ga4', account_ref = 'ga4:<site_id>'`. Campaigns map to the GA4 property's site automatically (`mapped_by = 'auto'`), and can be re-pointed to a product page/site in Settings when one account runs ads for several products.
- Currency: GA4 reports cost in the **property's** currency (Admin → Property details). Make sure it matches the Ads account, or ROAS is off.
- Quota: one extra Data API report per linked site per day (~10 core tokens of the ~25k/day per property). Counts against the existing `ga4` provider budget; no new provider needed.
- Cron: runs inside `/api/cron/ga4-sync` on the existing **05:45 UTC** schedule. Zero extra cron slots, zero extra routes.

Limits of this route: no keyword/search-term detail, no ad-group detail, cost appears only after GA4 processes the day (~24h), and only for Google Ads accounts linked to a property this dashboard reads.

### 2b. Optional later: Google Ads API (keywords, search terms, budgets)

Only worth it when spend is large enough that keyword and search-term reports matter in the dashboard rather than in the Google Ads UI.

Setup Junaid does himself:

1. **Google account**: use the Google account that owns the Google Ads **manager account (MCC)**. Create a manager account (free) under the Widgetsflow Google Workspace identity, and link the client Ads account(s) to it, so one login covers agency and product accounts.
2. **Developer token**: Google Ads manager account → Admin → **API Center**. Apply for access; the token starts at Test access. Ask for the lowest production level (Explorer or Basic; check the current daily-operation limits on the API Center page). The application asks for a short design note; "internal reporting dashboard, read-only, daily pull" is the honest one-liner.
3. **OAuth**: in the Google Cloud project that already holds the dashboard's OAuth client, enable the **Google Ads API** and add the scope `https://www.googleapis.com/auth/adwords` to the consent screen. The dashboard then gets a "Connect Google Ads" button using the same client and `/api/auth/google/callback` (state prefix `gads.`), its own refresh token like GA4.
4. Enter the developer token and the manager (login) customer id in **Settings → Integrations → Google Ads** (developer token encrypted in `app_settings`). The UI lists accessible customers (`customers:listAccessibleCustomers`) to pick from; nothing is typed into code.

Build:

- `src/lib/google-ads.js`: token refresh (reuse `refreshGa4AccessToken`-style helper), `googleAds:searchStream` with GAQL:
  `SELECT segments.date, campaign.id, campaign.name, campaign.status, metrics.cost_micros, metrics.clicks, metrics.impressions FROM campaign WHERE segments.date DURING LAST_7_DAYS`
  and a keyword view (`keyword_view`) and optionally `search_term_view` into `ad_daily_keywords`. Headers `developer-token`, `login-customer-id`. Pin the API version in one constant (Google retires versions roughly yearly).
- **Conversions still from GA4**, not Google Ads: `ad_daily.conversions` for `via = 'api'` rows is filled from the GA4 campaign report (2a) by campaign id, so both routes show the same conversion numbers.
- Provider `google_ads` in `PROVIDERS`: daily cap well under the token's daily-operation limit (e.g. 500); one `searchStream` per customer per day plus one for keywords.
- Cron: `/api/cron/ads-sync` appended to the **05:45 UTC** schedule after `ga4-sync`.

Effort: **2a ≈ 1.5 days**, 2b ≈ 3 days (plus Google's token review time, days to weeks).

---

## 3. Apple Ads (iOS apps: Evervalid first, campaign starting 2027-01-01)

### Setup Junaid does himself

1. In Apple Ads (the Widgetsflow account), **Account Settings → User Management → Invite user**: invite an address he controls with the role **API Account Read Only**. Accept the invite, sign in as that user.
2. On his Mac, generate the key pair (the private key never leaves his machine or the dashboard's encrypted store):
   ```bash
   openssl ecparam -genkey -name prime256v1 -noout -out apple-ads-private.pem
   openssl ec -in apple-ads-private.pem -pubout -out apple-ads-public.pem
   ```
3. In Apple Ads as the API user: **Account Settings → API → paste the public key**. Apple shows **clientId, teamId, keyId**.
4. In the dashboard **Settings → Integrations → Apple Ads**: paste clientId, teamId, keyId and the private key PEM. The private key is encrypted with `crypto.js` into `app_settings` (same as the App Store Connect `.p8`). Delete the local `.pem` files afterwards, or keep them in a password manager. Never paste them into a chat, an issue or a commit.

### How the dashboard authenticates (OAuth client credentials)

- Client secret = ES256 JWT signed with the private key (`signEs256` from `src/lib/jwt.js`): `iss` = teamId, `sub` = clientId, `aud` = `https://appleid.apple.com`, `iat`, `exp` up to 180 days; header `kid` = keyId. Re-made on each sync, nothing long-lived stored.
- `POST https://appleid.apple.com/auth/oauth2/token` with `grant_type=client_credentials`, `client_id`, `client_secret`, `scope=searchadsorg` → 1-hour access token.
- `GET https://api.searchads.apple.com/api/v5/acls` lists orgs the user can read. Settings shows them; the chosen org id goes into `ad_accounts.account_ref` (in D1, not in the repo). Every call sends `X-AP-Context: orgId=<id>`.

### What it pulls

- `POST /api/v5/reports/campaigns` with `granularity: DAILY`, a 7-day window (backfill up to 90 days per request), `returnRowTotals: false`. Per campaign per day: `localSpend`, `impressions`, `taps`, `totalInstalls` (tap + view-through), `tapInstalls`, `totalAvgCPI`. Campaign metadata gives `adamId` (the App Store app id).
- `POST /api/v5/reports/campaigns/{id}/keywords` for each campaign that spent in the window → `ad_daily_keywords` (keyword, match type, spend, taps, installs). Search-term report later if useful.
- **Mapping**: `adamId` → the iOS product whose `app_links.app_ref` is that app id → `site_id`, `mapped_by = 'auto'`. No manual step for Evervalid.

### Join with existing app stats

Per iOS product per day, the Ads view puts side by side:

| From | Column |
|---|---|
| `app_daily.installs` | all first-time downloads (App Store Connect) |
| `ad_daily.installs` | installs Apple Ads attributes |
| difference | "other installs" (organic + everything else); labelled as an estimate, because Apple Ads counts view-through and re-downloads differently from Sales reports |
| `ad_daily.cost_micros` | spend |
| spend ÷ ads installs | CPI / CPA |
| `app_proceeds` (same currency) | proceeds in the window → ROAS = proceeds ÷ spend, labelled "all proceeds, not only from ads" until per-install revenue exists |

No SDK, no AdServices attribution call inside Evervalid: that keeps the app's privacy label unchanged. Apple's own reports are enough at this budget.

### Cron, quotas

- `/api/cron/apple-ads-sync` appended to the **17:30 UTC** schedule, after `apps-sync` (Apple Ads days settle in the org's time zone; 17:30 UTC is after Pacific midnight + processing, and the installs from `apps-sync` are fresh then). No new cron slot.
- Provider `apple_ads` in `PROVIDERS`: daily cap ~300 (a token, an ACL read, one campaign report, one keyword report per active campaign). Apple doesn't publish a hard number; back off on 429 with the existing cooldown logic.
- Before 2027-01-01 the sync returns zero rows; that's fine, it lets the connection be tested in December.

Effort: **≈ 3 days** (auth + reports + mapping + join view).

---

## 4. UTM campaigns (ChatGPT ads tests, newsletters, anything without an API)

### What already works

- `collect.js` stores `utm_source / utm_medium / utm_campaign / utm_term / utm_content` per session; `conversions` and `cal_bookings` copy them from the session that converted.
- `channels.js` classifies `utm_medium` in `PAID_MEDIUMS` (`cpc`, `ppc`, `paid`, `paid_social`, `display`, …) as **Paid**, and Paid wins over every other rule.

### Gaps found in the code, and fixes

1. **ChatGPT ads would be counted as organic AI traffic** unless the medium says paid. ChatGPT already adds `utm_source=chatgpt.com` to cited links, and `AI_ASSISTANTS` treats that source as the AI-assistants channel. Convention for every paid ChatGPT link: `utm_source=chatgpt&utm_medium=cpc&utm_campaign=<product>-<test>`. With `cpc`, Paid wins. Document it on the Ads page next to a small **UTM link builder** (product, source, campaign → copyable URL).
2. **Google Ads clicks without UTMs land as Organic search.** Auto-tagging adds only `gclid`, which the tracker ignores, and the referrer is google.com. Two fixes, do both:
   - No-code, Junaid does it: Google Ads → account settings → **Final URL suffix** `utm_source=google&utm_medium=cpc&utm_campaign={campaignid}`. Same idea for Microsoft Ads if ever used.
   - Small code fix: in `collect.js`, when the landing URL has `gclid`, `gbraid`, `wbraid`, `msclkid` or `fbclid` and no `utm_medium`, set `utm_medium = 'cpc'` and `utm_source` to the network (`google`, `bing`, `meta`). **Store only that, never the click id value.** (Meta in §5 is the one exception, and only with consent.)
3. **No cost for UTM-only channels.** Add `provider = 'manual'` accounts: in the Ads page, "Add spend" (campaign = `utm_campaign`, date or date range, amount, currency). A range is spread evenly over its days into `ad_daily`. The same thing through the agent API for Grok Bot: `POST /api/agent/ads/spend` (write scope, from #38).
4. **Newsletters**: sponsorships are paid → `utm_medium=paid_newsletter` (add to `PAID_MEDIUMS`); own newsletter stays `utm_medium=email` (Email channel, no cost).

Effort: **≈ 1.5 days** (click-id rule + tests, manual spend UI/API, link builder).

---

## 5. Meta (later, optional): Conversions API, server-side only

Only if Meta campaigns start, and only for **widgetsflow.com service pages**. No browser pixel anywhere; nothing at all on Distract, Evervalid or other privacy-positioned products.

How it would fit:

- **Consent first.** widgetsflow.com service pages get a consent banner with "Allow ad measurement" (off by default). The tracker records the choice on the session (`sessions.ad_consent`). No consent → nothing ever goes to Meta.
- **Click id.** With consent and an `fbclid` on the landing URL, the tracker stores `fbc` (`fb.1.<ms>.<fbclid>`) on the session. Without consent the `fbclid` is dropped (§4 fix 2 still marks the session as paid, which needs no consent because nothing leaves the dashboard).
- **Events.** The existing signed Cal.com webhook (`cal_bookings`) already links a booking to its session. On `BOOKING_CREATED` for a consented session, the server sends `POST https://graph.facebook.com/<version>/<dataset id>/events` with `event_name: "Schedule"` (or `Lead` for contact forms), `action_source: "website"`, `event_id` = booking uid (dedupe), `event_time`, `user_data: { em: sha256(lowercased email), fbc, client_user_agent }`. The email comes from the webhook payload, is hashed in memory and **never stored** (today `cal_bookings` keeps only the attendee domain; that stays).
- **Log table** `meta_capi_events (event_id PK, site_id, event_name, sent_at, status, error)` so sends are auditable and never doubled.
- **Spend.** Marketing API Insights (`/act_<id>/insights?level=campaign&time_increment=1&fields=spend,impressions,clicks,campaign_id,campaign_name`) with a **system-user token** that has only `ads_read`, into `ad_daily` with `provider = 'meta'`. Conversions column = our own consented bookings by `utm_campaign`, not Meta's modelled numbers.
- Secrets Junaid would create: a Meta Business **system user** with `ads_read` + the dataset's CAPI access token. Both pasted into Settings (encrypted). Privacy policy on widgetsflow.com updated to name Meta as a recipient for consented ad measurement.
- Cron: Insights pull inside the 05:45 `ads-sync` route. CAPI sends happen in the webhook, not on cron.

Effort: **≈ 3 days** + the consent banner on widgetsflow.com (separate repo).

---

## 6. UI

- **Ads tab per product**: `src/pages/analytics/[siteId]/ads.js`, a new entry in `DashboardLayout.js` tabs (`{ key: 'ads', label: 'Ads', href: '/ads' }`), shown only when the site has an `ad_campaigns` row or manual spend. Uses the normal date picker.
  - Header tiles: Spend, Results (bookings / payments / installs depending on `sites.kind`), **CPA**, **ROAS** (or "needs one currency"), each vs previous period.
  - Chart: daily spend bars with results as a line.
  - Table per campaign: platform, campaign, spend, clicks/taps, CTR, our results, platform conversions, CPA, ROAS, status. Unassigned campaigns get an "Assign to product" control.
  - iOS products: the install split from §3. Apple keywords table (spend, taps, installs, CPI) with the ASO tab's keyword ranks side by side where the keyword matches.
  - UTM link builder and "Add spend" (§4).
- **Growth tab**: one "Paid" card (spend, results, CPA this period) linking to the Ads tab, so organic and paid sit next to each other without mixing.
- **Settings → Integrations**: `AdsIntegration.js` with Google Ads (GA4 link status per property; optional API connect), Apple Ads (credential form, org picker, test button), Meta (later). Each shows last sync and last error like the existing integrations, and the new providers appear in `ApiLimits.js`.
- **Portfolio** (`/api/portfolio`): spend and CPA per product on the overview, so the products can be compared.

---

## 7. Agent API (Grok Bot)

`GET /api/agent/ads?days=28&limit=25` (read token; the token's own product only; `days` 1–90 like the others):

```json
{
  "site": { "id": 0, "name": "…", "kind": "ios_app" },
  "days": 28,
  "currency_note": "Costs are in each account's currency; ROAS only where revenue uses the same currency.",
  "totals": { "spend": 0, "currency": "USD", "clicks": 0, "impressions": 0, "results": 0, "result_kind": "installs",
              "cpa": null, "roas": null, "vs_previous": { "spend_pct": null, "results_pct": null, "cpa_pct": null } },
  "by_platform": [ { "provider": "apple_ads", "spend": 0, "results": 0, "cpa": null } ],
  "campaigns": [ { "provider": "apple_ads", "campaign": "…", "status": "ENABLED", "spend": 0, "taps": 0,
                   "installs": 0, "platform_conversions": 0, "cpa": null, "roas": null } ],
  "keywords": [ { "keyword": "…", "match_type": "EXACT", "spend": 0, "taps": 0, "installs": 0, "cpi": null } ],
  "installs_split": { "app_store_installs": 0, "ads_installs": 0, "other_installs_estimate": 0 },
  "daily": [ { "date": "2027-01-01", "spend": 0, "results": 0 } ],
  "unassigned_campaigns": 0,
  "flags": [ "campaign … spent with 0 results in 7 days" ]
}
```

- Added to `GET /api/agent` endpoints and `sources` (`google_ads`, `apple_ads`, `meta`, `manual_spend` with linked/last sync), and a compact `ads` block in `/api/agent/summary`.
- `POST /api/agent/ads/spend` (write scope): `{ campaign, from, to, amount, currency, source }` for manual spend (§4).
- `flags` feed Grok Bot's weekly report: it can `POST /api/agent/reports` with `source: "grok-bot"` and findings like `check: "ads_zero_results"`, so wasted spend shows up in the Reports fix list from #38.
- When built, the endpoint is documented in a new `docs/ads.md`, like `docs/reports.md`.

---

## 8. Cron summary (no new slots)

| Schedule (UTC) | Today | Adds |
|---|---|---|
| `45 5 * * *` | ga4-sync, growth-sync, reports-import | GA4 ads report inside `ga4-sync`; `/api/cron/ads-sync` after it (Google Ads API if 2b, Meta Insights if §5, manual-spend housekeeping) |
| `30 17 * * *` | apps-sync, aso-sync | `/api/cron/apple-ads-sync` after `apps-sync` |

Each route is independent (`runCron` keeps going if one fails), skips accounts synced in the last 20h unless forced, and records `last_error` on the account. A "Sync now" button per account in Settings for testing.

---

## 9. Secrets and accounts Junaid creates (never handled by Claude)

| Platform | What | Where it goes |
|---|---|---|
| Google (route 2a) | Link the Google Ads account to the GA4 property; auto-tagging on; Final URL suffix with UTMs | Google Ads / GA4 admin only. Nothing new in the dashboard |
| Google (route 2b, optional) | Manager account, developer token, Google Ads API enabled + `adwords` scope on the existing OAuth client | Developer token pasted in Settings (encrypted). Then "Connect Google Ads" OAuth |
| Apple Ads | API Read Only user, local EC key pair, public key uploaded; clientId/teamId/keyId | Settings → Apple Ads (private key encrypted) |
| Meta (optional) | System user with `ads_read`, CAPI dataset token, consent banner, privacy policy line | Settings → Meta (encrypted) |
| Cloudflare | Nothing new: existing `APP_ENCRYPTION_KEY` and `CRON_SECRET` cover it | `npx wrangler d1 migrations apply traffic-source-db --remote` for 0020 |

Account ids (customer ids, Apple org id, Meta act id) are chosen in Settings and stored in D1. They are not secrets, but they stay out of the public repo, tests use made-up ids.

---

## 10. Privacy notes

- Product sites (Distract, Smart Profiles, Evervalid, Pixelhand, Claimbite, StoreCleared, Snapdown) get **no ad pixel, no SDK, no click-id storage**. Ads measurement for them is platform-side (Apple Ads reports, GA4 where GA4 already runs) plus first-party UTMs.
- Evervalid: no AdServices/attribution code in the app; its App Store privacy label does not change.
- Click ids (`gclid`, `fbclid`, …) are used only to mark a session as paid; the value is not stored, except `fbc` on consented widgetsflow.com service-page sessions if Meta happens.
- Nothing personal is sent to any ad platform except the hashed email in a consented Meta CAPI event; the plain email is never stored.
- The ads data itself (spend, campaigns) is business data, visible only to the dashboard user and per-site agent tokens.

---

## 11. Order and effort

| Step | Needs | Effort |
|---|---|---|
| 1. Migration 0020 + `ad_*` tables + Ads tab shell + `/api/agent/ads` | #38 merged | 2 days |
| 2. UTM fixes (click-id → paid, ChatGPT convention, manual spend, link builder) | 1 | 1.5 days |
| 3. Google Ads cost via GA4 | 1, Ads↔GA4 link | 1.5 days |
| 4. Apple Ads API + install join | 1, Apple Ads API user | 3 days |
| 5. Growth card, portfolio, Settings polish, docs, tests | 1–4 | 1.5 days |
| **Core total** | | **≈ 9.5 days** |
| 6. Google Ads API (keywords, search terms), optional | developer token approved | 3 days |
| 7. Meta CAPI + Insights, optional | Meta campaigns + consent banner | 3 days |

Apple Ads (step 4) should land before 2027-01-01 if possible, so Evervalid's first campaign day is in the dashboard; steps 1 and 4 alone are ≈ 5 days.

## 12. Decisions needed from Junaid

1. **Google Ads route**: cost through GA4 only (recommended to start), or also the Google Ads API with a developer token?
2. **Which Google account** owns the Ads account(s), and whether to set up a manager account now.
3. **Which products get ads, and the monthly budget per platform**, so CPA targets and the "spent with no results" flag thresholds can be set.
4. **Meta at all?** If yes: consent banner on widgetsflow.com and a privacy-policy update come first.
5. **Currency**: one billing currency across ad accounts (simplest, makes ROAS work), or keep several and accept per-currency ROAS.
6. **What counts as a result** per product: Cal booking, Stripe payment, GA4 key event, install. Default: bookings + payments for widgetsflow.com, installs for iOS apps.
