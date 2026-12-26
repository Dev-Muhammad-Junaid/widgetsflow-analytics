# Design: every product in one place, and the redesign

Status: proposal, nothing here is built yet. Written 2026-12-10.

## Goal

One private dashboard at analytics.widgetsflow.com for everything Widgetsflow ships: websites, Chrome extensions, Cal.com booking links, iOS apps and Android apps. Each sits beside its search and AI visibility (SEO, AEO, GEO), and AI agents can read all of it through the read-only agent API.

What already exists (PRs 1–3 of this stack):

- `sites.kind` with `website`, `chrome_extension`, `cal_link`, `ios_app` and `android_app`. Every product is a row in `sites`, so tokens, the agent API, sharing and deletion work for all kinds without new plumbing.
- The agent API (`/api/agent/*`), with per-site read-only tokens.
- Channel groups, with AI assistants as their own channel.
- Google Search Console, Bing Webmaster and GA4, synced daily into D1.

## Data model

Keep one table for products (`sites`) and add per-kind integration tables, the same way Search Console, Bing and GA4 already work:

| Kind | Identity column (new `sites.external_id`) | Integration tables |
|------|-------------------------------------------|--------------------|
| website | domain (existing) | gsc_*, bing_*, ga4_* (existing) |
| chrome_extension | Chrome Web Store item id | `cws_daily` (imported stats), events from the extension |
| cal_link | Cal.com username/event slug | `cal_bookings`, `cal_daily`, link clicks in `sessions` |
| ios_app | App Store app id (e.g. Evervalid 6833135509) | `asc_daily`, `asc_reviews`, `asc_ratings` |
| android_app | package name | `play_daily`, `play_reviews`, `play_vitals` |

Rules that carry over from today:

- Each migration has a D1 file and a SQLite twin, and the parity test stays green.
- Every sync stores `status`, `last_sync_at`, `last_error` and `sync_started_at` on its link row, heals gaps, and never runs D1 statements in parallel.
- Every kind adds a block to `/api/agent/summary` and gets its own `/api/agent/<kind>` endpoint.

A **portfolio** grouping (`portfolios` table plus `sites.portfolio_id`) lets "Distract" hold its Chrome extension, Safari app and website together. A token can later be scoped to a portfolio instead of one site.

## Chrome extensions

The Chrome Web Store has no public statistics API, so two sources are combined.

1. **First-party events from the extension**, sent to the existing `/api/collect` (which already allows any origin) as `type: "event"`:
   - `chrome.runtime.onInstalled` → `extension_installed` / `extension_updated`, with the version.
   - A daily `chrome.alarms` heartbeat → `extension_active`. This gives daily active installs, which the Web Store does not show per day.
   - `chrome.runtime.setUninstallURL("https://analytics.widgetsflow.com/x/<siteId>/uninstalled?v=<version>")` → a small route that records `extension_uninstalled` and redirects to a feedback page.
   - Feature events (`blocked_feed`, `settings_opened`, …) with `window.__ts.track`-style names.

   Privacy: use a random install id in `chrome.storage.local`, with no URLs or browsing data. Declare it in the Web Store privacy practices and the privacy policy, as the extension-launch skill already requires.

   Ship it as a tiny `ts-extension.js` helper (about 1 KB, no dependencies) that the extension imports.
2. **Web Store stats import.** Upload the CSV the Developer Dashboard exports (users, installs, uninstalls, impressions by day) into `cws_daily`. Manual monthly upload first; automate later only if Google adds an API.

Dashboard: active installs, installs vs uninstalls, version adoption, and top features. Store listing traffic comes from UTM-tagged links that point at the listing.

## Cal.com booking links

1. **Owned short links.** `analytics.widgetsflow.com/go/<slug>` records a session (referrer, UTM tags, country, device) and then sends a 302 to the Cal.com URL, passing the UTM tags through. This gives clicks per channel, including AI assistants, for every place a booking link is shared.
2. **Webhooks.** A Cal.com webhook to `/api/hooks/cal/<siteId>` receives `BOOKING_CREATED`, `BOOKING_RESCHEDULED` and `BOOKING_CANCELLED`. It is verified with the webhook secret (HMAC-SHA256 signature header) and stored in `cal_bookings`. A booking counts as a **conversion** for the session that clicked the short link, matched by the UTM/visitor id passed through, so bookings show by channel, landing page and AI assistant.

Check before building: the exact webhook payload fields and whether Cal.com echoes UTM parameters from the booking URL. If it doesn't, match by time window and email domain as a fallback.

## iOS apps (App Store Connect)

The App Store Connect API authenticates with an ES256 JWT signed by a `.p8` key (issuer id + key id, 20-minute lifetime). Workers can sign it with WebCrypto, so no extra service is needed. Store the key encrypted in `app_settings`, the same way Stripe and Google secrets are.

| Data | Source |
|------|--------|
| Impressions, product page views, downloads, conversion rate, by source (App Store search, browse, web referrer, app referrer) | **Analytics Reports API**: create an ongoing report request per app once, then fetch daily report instances (gzipped TSV) |
| Units and proceeds | Sales and Trends reports (`salesReports`, daily) |
| Written reviews | `customerReviews` for the app, including replies |
| Average rating and count per country | the public iTunes lookup endpoint (`itunes.apple.com/lookup?id=…&country=…`) |

ASO/AEO angle: App Store **search** impressions and downloads per day are the app's "Search Console". Web referrers that are AI assistants (from the report's referrer source, run through `src/lib/channels.js`) are the app's AEO signal. Keyword rankings inside the App Store have no Apple API; if wanted later, use a paid ASO data provider.

Apps to start with: Evervalid, Distract and Pixelhand.

## Android apps (Google Play)

| Data | Source |
|------|--------|
| Installs, uninstalls, active devices, ratings by day | The monthly CSV reports Play Console writes to its Google Cloud Storage bucket. Read with a service account that has access to that bucket. |
| Crash and ANR rates | Play Developer Reporting API |
| Reviews with text (recent) | Android Publisher API `reviews.list` |
| Store listing acquisition (search vs explore vs referrers) | Same GCS reports (store performance) |

These use a Google service account (JSON key, encrypted at rest), not the user OAuth flow. That also avoids the different-Google-account problem.

## Search, keywords and AI visibility (SEO / AEO / GEO)

Already stored: Search Console queries, pages, countries and devices; Bing queries, pages and crawl; GA4 and tracker AI-assistant referrals.

Next, in order of value for cost:

1. **Keyword watchlist.** Pin queries and see daily position, clicks and CTR from Search Console and Bing, with alerts when a pinned query drops more than 3 positions week over week. No new data source needed.
2. **AI answer tracking (AEO/GEO).** A list of prompts per product ("best Webflow agency for SaaS", "app to track document expiry dates") run weekly against assistant APIs that cite sources: Claude with web search, Perplexity, OpenAI and Gemini, each with a key. For each answer, store whether the product is mentioned, whether it is cited, the cited URLs and which competitors appear. Cost: about prompts × assistants × 4 runs a month. Start with 20 prompts on 2 assistants.
3. **Content gaps.** Join pages that get AI-assistant referrals (tracker and GA4) with Search Console queries and the prompt results above, to show pages that get cited but don't convert, and queries with impressions but no page that answers them.
4. The `widgetsflow-seo` Managed Agent reads all of it through `/api/agent/*`. Its weekly report can then cover rankings and AI visibility, not only technical SEO.

## Redesign

Information architecture:

```
Portfolio overview          all products: traffic, conversions, AI share, alerts
├─ Product (any kind)
│  ├─ Overview              kind-specific headline numbers + trend
│  ├─ Traffic / Usage       sessions & channels (web), installs & actives (ext/app), clicks & bookings (cal)
│  ├─ Search                Search Console + Bing (+ App Store / Play search for apps)
│  ├─ AI visibility         AI-assistant referrals + prompt tracking
│  ├─ Conversions           Stripe, bookings, key events
│  └─ Settings              tracking snippet, integrations, agent tokens
└─ Integrations             Google (GSC, GA4), Bing, App Store Connect, Play, Cal.com, Stripe
```

Principles: one left rail of products grouped by portfolio, kind-aware tabs (no empty GSC tab on an iOS app), a light, calm middle with dense tables, and every number able to link to the agent API field that produces it.

Visual direction: build the **portfolio overview** and **one product page** in both **Signal Press** (your design-system artifact) and **Skyglass**, as a side-by-side gallery. Then build the chosen one over the existing pages, page by page, so the dashboard keeps working throughout.

## Order of work

1. Merge PRs 1–3, deploy, run the remote D1 migrations (with your OK), give the `widgetsflow-seo` agent its token.
2. Redesign gallery (Signal Press vs Skyglass) → pick → shell and navigation.
3. Chrome extension helper + uninstall route (Distract first).
4. Cal.com short links + webhooks.
5. App Store Connect sync (Evervalid first).
6. Google Play sync.
7. Keyword watchlist, then AI answer tracking.

Each step is its own PR, with migrations, tests and a `wrangler dev` check.
