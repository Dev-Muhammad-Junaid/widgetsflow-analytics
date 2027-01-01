# Widgetsflow Analytics

Self-hosted web, app and search analytics with an agent API for Widgetsflow's sites and apps. It runs on **Cloudflare Workers**, **D1** and **OpenNext** (a VPS/SQLite path is still supported).

Website traffic, conversions and affiliates, plus Google Analytics 4, Google Search Console, Bing Webmaster, AI answers, App Store / Google Play / Chrome Web Store listings, Cal.com bookings and reports, all in one dashboard, with a read-only agent API so AI agents can query it.

![Widgetsflow Analytics dashboard](demo-image.png)

| Resource | Link |
|----------|------|
| Cloudflare deploy guide | [DEPLOY.md](./DEPLOY.md) |
| Origins and changes | [ATTRIBUTION.md](./ATTRIBUTION.md) |
| Original project | [mddanishyusuf/traffic-source](https://github.com/mddanishyusuf/traffic-source) |

## About this project

The original [traffic-source](https://github.com/mddanishyusuf/traffic-source) targets Node.js with **SQLite** and background workers via `setInterval`. **This repo keeps that path** for VPS/Railway/local dev and **adds Cloudflare**:

- **Workers + D1** — no VPS; database is Cloudflare D1
- **OpenNext** — Next.js 16 on the Workers runtime
- **Cron HTTP endpoints** — Stripe sync, aggregation, GSC sync, backups (Workers have no long-lived `setInterval`)
- **`ctx.waitUntil()`** — GSC initial backfill after linking a property
- **`ALLOW_REGISTRATION`** — optional multi-tenant sign-up on a shared instance

You can still run the app exactly like upstream on SQLite; set `DATABASE_DRIVER` unset (or omit) and use `npm run dev` / `npm start`.

## Features

- **Real-time Analytics** — Live visitor count, pageviews, sessions, bounce rate, and session duration
- **Traffic Sources** — Referrers, UTM parameters (source, medium, campaign, term, content)
- **Geo Tracking** — Country and city-level visitor data via Cloudflare proxy headers
- **Device & Browser** — Browser, OS, device type, and screen resolution breakdowns
- **Google Search Console** — One-click connect, drill into any keyword to see its pages, countries, and devices on a single screen
- **Conversion Tracking** — Stripe integration that auto-syncs payments every 60 seconds — no webhooks needed
- **Affiliate System** — Create affiliates with custom commission rates, shareable referral links, and public dashboards
- **Visitor Journeys** — Full session replay showing every page a visitor viewed before converting
- **Multi-site** — Track multiple websites from a single dashboard
- **Lightweight Script** — ~3KB tracking snippet with SPA support (pushState/popstate)
- **Privacy-first** — No cookies for tracking, all data stays on your infrastructure
- **SQLite or D1** — SQLite on VPS/Railway; **Cloudflare D1** on Workers

## Tech Stack

- **Framework:** Next.js 16 + React 19
- **Database:** SQLite (`better-sqlite3`) *or* **Cloudflare D1**
- **Hosting:** VPS + PM2, Railway, or **Cloudflare Workers** (OpenNext)
- **Payments:** Stripe API (polling-based, no webhooks)
- **Auth:** JWT with httpOnly cookies
- **Styling:** SASS
- **Charts:** Recharts

## Quick Start

### Option 1: Deploy on Cloudflare (Workers + D1)

Serverless hosting on Cloudflare — no VPS. Full guide: **[DEPLOY.md](./DEPLOY.md)**.

```bash
git clone https://github.com/Dev-Muhammad-Junaid/widgetsflow-analytics.git
cd widgetsflow-analytics
cp wrangler.jsonc.example wrangler.jsonc
# Edit wrangler.jsonc (URL, domain, ALLOW_REGISTRATION)
npm install
npx wrangler d1 create traffic-source-db
# Add database_id to wrangler.jsonc, then:
npx wrangler d1 migrations apply traffic-source-db --remote
npx wrangler secret put JWT_SECRET
npx wrangler secret put APP_ENCRYPTION_KEY
npx wrangler secret put CRON_SECRET
npm run deploy   # stops if a hostname in tracker-hosts.json is missing from wrangler.jsonc
```

**Multi-tenant (open registration):** set in `wrangler.jsonc` `vars`:

```jsonc
"ALLOW_REGISTRATION": "true"
```

**Single-tenant (first user only):** omit or set `"ALLOW_REGISTRATION": "false"`.

On D1/Workers, background jobs use HTTP cron (not `setInterval`). Configure cron hits for `stripe-sync`, `aggregate`, `gsc-sync`, and `backup` — see [DEPLOY.md](./DEPLOY.md).

### Option 2: One-click deploy on Railway (upstream-style)

No VPS setup needed — deploy in one click and you're live in under a minute.

[![Deploy on Railway](https://railway.app/button.svg)](https://railway.com/deploy/traffic-source)

Uses SQLite; no D1/Workers configuration required. See [upstream repo](https://github.com/mddanishyusuf/traffic-source) for Railway-specific notes.

### Option 3: Self-host on a VPS (upstream-style)

Same as the [original traffic-source](https://github.com/mddanishyusuf/traffic-source#option-2-self-host-on-a-vps) VPS guide.

#### Prerequisites

- Node.js 20+
- A VPS ($4/mo on Hetzner or $6/mo on DigitalOcean works great)
- Cloudflare account (free tier) for geo data + CDN

#### 1. Clone and install

```bash
git clone https://github.com/Dev-Muhammad-Junaid/widgetsflow-analytics.git
cd widgetsflow-analytics
npm install
```

#### 2. Configure environment

```bash
cp .env.local .env.production
```

Edit `.env.production`:

```env
JWT_SECRET=your-random-64-char-hex-string
JWT_EXPIRY=7d
NEXT_PUBLIC_APP_URL=https://your-domain.com
DATABASE_PATH=./data/analytics.db
```

Do **not** set `DATABASE_DRIVER=d1` on VPS — leave it unset so SQLite is used.

Generate a secure JWT secret:

```bash
openssl rand -hex 32
```

#### 3. Build and run

```bash
npm run build
npm start
```

The app runs on port 3000 by default. Background sync (Stripe, GSC) runs via `src/instrumentation.js` automatically on Node.

#### 4. Set up Cloudflare proxy

1. Add your domain to Cloudflare (free plan)
2. Point DNS A record to your VPS IP
3. Enable the orange cloud (proxy) toggle
4. Done — Cloudflare will now send `cf-ipcountry` and `cf-ipcity` headers automatically

#### 5. First login

Visit your domain and register.

- **Default:** only the **first** user can register; then registration closes.
- **Shared instance:** set `ALLOW_REGISTRATION=true` in your environment so anyone can sign up (each user’s sites stay isolated).

## Production Deployment (VPS)

### Using PM2 (recommended)

```bash
# Install PM2 globally
npm install -g pm2

# Start the app
pm2 start npm --name "trafficsource" -- start

# Auto-restart on reboot
pm2 startup
pm2 save
```

### Zero-downtime deploys

The included deploy script pulls latest changes, builds in a temp directory, swaps atomically, and restarts PM2:

> **Note:** `npm run deploy` runs **OpenNext + Wrangler** (Cloudflare). On VPS, use `npm run build && pm2 restart trafficsource` or `scripts/deploy.sh`.

### Nginx reverse proxy

```nginx
server {
    listen 80;
    server_name your-domain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```

Since Cloudflare handles SSL, you can use Cloudflare's Origin CA certificate or Full (Strict) mode.

## Adding the Tracking Script

After creating a site in the dashboard, add this to your website's `<head>`:

```html
<script defer src="https://your-domain.com/t.js" data-site="YOUR_SITE_ID"></script>
```

That's it. The script automatically tracks:
- Pageviews (including SPA navigation)
- Referrers and UTM parameters
- Screen dimensions
- Affiliate referrals (`?ref=affiliate-slug`)

If your page addresses can hold private details (a search, a quote number, a
sign-in token), add `data-strip-query` to the tag. The query string and hash are
then never sent, and neither is the previous page on the same site. UTM tags and
`?ref=` are still recorded:

```html
<script defer src="https://your-domain.com/t.js" data-site="YOUR_SITE_ID" data-strip-query></script>
```

Visits to a local or Cloudflare preview copy of a site (`localhost`, `*.pages.dev`,
`*.workers.dev`) are not recorded, unless that address is the one the product is
saved under.

## Custom Events

Record any named interaction — button clicks, plan selections, signups —
alongside pageviews. Two ways, no extra script needed.

**Markup only** — add `data-ts-event` to any element; clicks are captured
automatically, including clicks on children:

```html
<button data-ts-event="signup_clicked">Start free trial</button>
```

**JavaScript** — for anything that isn't a click:

```javascript
window.__ts.track('plan_selected', { plan: 'pro', billing: 'annual' });
```

`track(name, props)` — `name` is trimmed to 64 characters; `props` is optional
and must serialise to 1KB or less, otherwise it is dropped and the event is
still recorded. Guard the call (`window.__ts?.track?.(...)`) if your script can
run before `t.js` has loaded.

Events appear in an **Events** panel on the site's analytics page, ranked by
total hits or by unique visitors, and respect whatever filters are active
(country, device, browser, channel, day).

**Events never distort your core metrics.** They do not increment
`page_views`, do not appear in the Pages report, and do not clear a session's
bounce flag — a visitor who lands, clicks ten buttons and leaves is still a
bounce with one pageview. They do refresh session activity, so an engaged
visitor's session duration reflects the interaction.

## Stripe Conversion Tracking

1. Go to your site's Settings and add your Stripe Secret Key
2. When creating Stripe Checkout Sessions in your app, pass the visitor tracking IDs:

```javascript
const session = await stripe.checkout.sessions.create({
  // ...your checkout config
  metadata: {
    ts_visitor_id: window.__ts.vid,
    ts_session_id: window.__ts.sid(),
  },
});
```

Widgetsflow Analytics polls Stripe every 60 seconds and automatically matches payments to visitor sessions — no webhook setup required.

On **Cloudflare**, polling is driven by the `/api/cron/stripe-sync` cron endpoint (not `setInterval`).

## Google Search Console

Connect your Google Search Console once and link any site to its property with a single click. Widgetsflow Analytics keeps the last 90 days of keyword data and surfaces what's actually actionable: winners, losers, opportunities, quick wins, and a keyword explorer that shows pages, countries, and devices for any single query — something GSC's own UI doesn't surface together.

### One-time setup (per Widgetsflow Analytics instance)

You need a Google Cloud OAuth client. Anyone using this instance shares the same client — you only do this once.

1. **Create a Google Cloud project** — [console.cloud.google.com/projectcreate](https://console.cloud.google.com/projectcreate)
2. **Enable the Search Console API** — [Search Console API](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com) → Enable
3. **Configure the OAuth consent screen** — [OAuth consent screen](https://console.cloud.google.com/apis/credentials/consent)
   - User type: **External**
   - Add scope: `.../auth/webmasters.readonly`
   - Add yourself (and any other users) under **Test users**
4. **Create OAuth credentials** — [Credentials](https://console.cloud.google.com/apis/credentials) → **Create credentials → OAuth client ID**
   - Application type: **Web application**
   - Under **Authorized redirect URIs**, paste the URI shown in Widgetsflow Analytics → **Settings → Integrations** (auto-detected from your deployed domain)
5. **Save Client ID + Client Secret in Widgetsflow Analytics** — Settings → Integrations → paste both → Save
6. **Click "Connect Google Search Console"** — authorize once, done

**Encryption at rest:**

| Deployment | Key storage |
|------------|-------------|
| VPS / Railway (upstream) | Auto-generated `data/.appkey` (back up with the database) |
| Cloudflare Workers | Wrangler secret `APP_ENCRYPTION_KEY` (`openssl rand -hex 32`) |

### Linking a site

On any site → **Search Console** tab → pick the matching property → backfill runs in the background.

| Deployment | How sync runs |
|------------|----------------|
| VPS / Railway | `setInterval` in `instrumentation.js` (hourly) |
| Cloudflare | `waitUntil` on link + `/api/cron/gsc-sync` (configure hourly cron) |

## Google Analytics 4

GA4 data syncs daily into D1 next to your own tracking: sessions, users, new users, pageviews, engagement rate, key events, channels, source/medium (with AI assistants picked out), pages and landing pages, for the last 90 days.

GA4 uses the same Google Cloud OAuth client as Search Console and the same redirect URI, but its **own Google connection**, so the account that owns GA4 can differ from the one that owns Search Console.

### One-time setup

1. In the same Google Cloud project, enable the [Google Analytics Data API](https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com) and the [Google Analytics Admin API](https://console.cloud.google.com/apis/library/analyticsadmin.googleapis.com).
2. On the [OAuth consent screen](https://console.cloud.google.com/apis/credentials/consent), add the scope `.../auth/analytics.readonly`, and add the GA4 owner's Google account under **Test users** if the app is in testing.
3. **Settings → Integrations → Google Analytics 4 → Connect Google Analytics**, and choose the account that owns your properties.
4. Open a site → **GA4** → pick its property. A 90-day backfill starts in the background.

On Cloudflare the daily sync runs from the `45 5 * * *` cron trigger (add it to `triggers.crons` in `wrangler.jsonc`; see `wrangler.jsonc.example`). **Resync all sites** in the header also syncs GA4. Agents read it from `GET /api/agent/ga4`.

## Channels and AI-assistant traffic (AEO / GEO)

Every session is grouped into a channel: **AI assistants**, Organic search, Social, Email, Paid, Referral, Other campaigns or Direct. The rules live in [`src/lib/channels.js`](src/lib/channels.js) and run as SQL, so they apply to all historical data.

**AI assistants** covers ChatGPT, Perplexity, Gemini, Claude, Copilot, Grok, DeepSeek, Meta AI, Mistral, You.com, Phind, Poe, Kimi and Qwen. A visit counts when the referrer is the assistant's domain (`chatgpt.com`, `perplexity.ai`, `gemini.google.com`, `claude.ai`, …) or when the link carries the `utm_source` the assistant adds (ChatGPT adds `utm_source=chatgpt.com`). Paid tags still win.

On the dashboard the sources panel has **Channel** and **AI assistants** tabs; clicking a row filters the whole page. The agent summary includes `channels`, `ai_assistants` (totals vs the previous period, per assistant, and the pages they land on) and `conversions.by_channel`.

Limits: Google's AI Overviews and AI Mode send ordinary `google.com` referrers, and many app-based assistants send none, so those visits show as Organic search or Direct.

## Agent API (for AI agents)

Give an AI agent (for example a Claude Managed Agent or Grok Bot) access to one site's data without a login. Tokens read only, unless created with **Can write reports**, which also lets the agent save reports and mark fix-list items (see [Reports](#reports)).

1. Open the site → **Settings → Agent Access** → name the token → **Create token**. Copy it; it is shown once.
2. The agent sends it as `Authorization: Bearer tsa_…`. In a Managed Agent, store it as a vault credential so it is added at egress.
3. Revoke it from the same card at any time. Only a SHA-256 hash is stored.

| Endpoint | Returns |
|----------|---------|
| `GET /api/agent` | The token's site, which data sources are linked, and the endpoint list |
| `GET /api/agent/summary?days=7&limit=10` | Visitors, sessions, pageviews, bounce rate and duration vs the previous period; daily series; top and entry pages; channels, AI-assistant traffic, sources, referrers, campaigns; countries, devices; events; conversions; compact Search Console, Bing and GA4 summaries |
| `GET /api/agent/ga4?days=28&limit=25` | GA4 totals vs the previous period, channels, source/medium, AI-assistant sessions, top and landing pages, daily series |
| `GET /api/agent/search?days=28&limit=25` | Search Console totals, top queries and pages, opportunities (positions 4–20), winners, losers, countries, devices; Bing totals, queries, pages, crawl history |
| `GET /api/agent/reports?limit=50&source=` | Reports for the product, newest first: date, source, title, cost, findings, new and gone since the previous report from the same source |
| `GET /api/agent/reports/<id>` | One report: its Markdown, its findings with their current status, and week-over-week |
| `GET /api/agent/findings?status=open&severity=&source=` | The fix list across every report, most severe first |
| `GET /api/agent/findings/<id>` | One finding and the reports that listed it |
| `POST /api/agent/reports` *(write)* | Save a report: `{ title, markdown, date?, source?, findings?, cost_usd?, external_ref?, full? }` |
| `PATCH /api/agent/reports/<id>` *(write)* | Update a report the bot wrote (imported reports are read-only) |
| `PATCH /api/agent/findings/<id>` *(write)* | `{ status: "open" \| "fixed" \| "ignored", note? }` |

`days` is 1–90, or give an exact window with `from=YYYY-MM-DD&to=YYYY-MM-DD` (the previous period is the same length right before it). `limit` is 1–50. `exclude_internal=1` drops internal/QA traffic the same way the dashboard does.

Filter the tracker data with any of `channel_group` (for example `AI assistants`), `ai_assistant` (`ChatGPT`), `channel` (a source), `country` (ISO code), `city`, `device`, `browser`, `os` and `page` (landing page). Filters are bound as SQL parameters; unknown keys are ignored. `GET /api/agent` lists them, along with today's API usage per platform.

Tokens are bound to one site (`?site=<id>` must match if given) and are never accepted by dashboard routes. Read tokens work only with `GET`; the `POST`/`PATCH` routes above answer `403 insufficient_scope` unless the token has the write scope, and every other agent endpoint stays `GET`-only for every token. Responses are `Cache-Control: no-store`.

```bash
curl -H "Authorization: Bearer $TS_AGENT_TOKEN" "https://analytics.example.com/api/agent/summary?days=7"
```

The whole dashboard also sends `X-Robots-Tag: noindex, nofollow`, so it drops out of search indexes.

## Reports

Each product has a **Reports** tab: research and audit reports by date and source, the report rendered from Markdown, a **Fix list** of findings across every report (open / fixed / ignored, filter by severity, mark status inline), and week-over-week (new and gone since the previous report from the same source). Full details, the findings format and the Grok Bot workflow are in [docs/reports.md](docs/reports.md).

- **SEO agent imports.** The daily `45 5 * * *` cron (after Growth) runs `/api/cron/reports-import`, which pulls finished runs of the Managed Agent deployments listed in `REPORT_AGENTS` ([`src/lib/report-import.js`](src/lib/report-import.js)) and stores `seo-report-<date>.md` (plus `findings.json`, or the "All findings" tables when there is none). Needs a Claude API key from the agent's Console workspace: `npx wrangler secret put ANTHROPIC_REPORTS_API_KEY`. **Import now** on the tab does the same for one product.
- **Bots** post with a write token (`POST /api/agent/reports`).
- **By hand**: **+ Add report** pastes Markdown (source `manual`).

Reports are stored as text and rendered without any raw HTML (no `dangerouslySetInnerHTML`; links are http(s)/mailto only). Bodies are capped at 256 KB and 1,000 findings.

## Portfolio and products

The home screen (`/sites`) is a single sheet across every product you track: websites, Chrome extensions, Cal.com links, iOS and Android apps. It shows sessions with the change against the previous period (or the same dates last year), Search Console clicks, AI-assistant sessions and the channel mix, then ranks every product in a sortable table. Filter by date range (presets or custom dates), kind, channel, device and internal traffic; the filters live in the URL, so a view can be bookmarked. The same numbers come from `GET /api/portfolio` (signed-in users only; same query parameters).

Each product keeps its own pages (overview, conversions, affiliates, Search Console, GA4, Bing, settings) under one header with a product switcher. Set a product's kind in its settings.

The look is the Signal Press system: paper and ink, serif figures, a yellow chart accent, and a dark theme from the nav. Set `NEXT_PUBLIC_APP_NAME` at build time to change the name in the nav and page titles.

### Demo data for local development

```bash
node scripts/seed-demo.mjs > /tmp/demo.sql
npx wrangler d1 migrations apply traffic-source-db --local
npx wrangler d1 execute traffic-source-db --local --file /tmp/demo.sql
npm run dev
```

This adds a demo user (the email and password are at the top of the script) with six products of every kind, about 200 days of sessions across every channel including AI assistants, and Search Console and GA4 rows. Local only: never run it against the remote database.

## API limits

Every call to Google Search Console, Google Analytics, Google sign-in and Bing goes through one limiter ([`src/lib/rate-limit.js`](src/lib/rate-limit.js)):

- a timeout on each request, and retries on 429, 5xx and network errors with exponential backoff and jitter (`Retry-After` is honoured);
- a daily call budget per platform, kept below each platform's published quota;
- a cooldown when a platform says to slow down (429, quota exceeded, Bing ThrottleIP). Later calls fail fast without touching the API, the sync stops after the first site instead of failing all of them, and the reason is stored on the link. The next scheduled run carries on.

**Settings → Integrations → API limits** shows today's usage and any pause, with **Resume now** to clear a cooldown by hand.

## Smoke test

```bash
npm run smoke -- https://analytics.example.com
AGENT_TOKEN=tsa_… npm run smoke -- https://analytics.example.com
AGENT_TOKEN=tsa_… SITE_ID=1 npm run smoke -- http://localhost:8787 --write
```

Read-only by default: noindex header, tracker script, auth on the agent, dashboard and cron routes, and (with a token) every agent endpoint, filters and date ranges. `--write` also sends tracked visits from ChatGPT and Perplexity plus an event, then reads them back through the agent API; use it against `wrangler dev`.

## Affiliate System

1. Go to your site's Affiliates page
2. Create an affiliate with a name, slug, and commission rate
3. Share their referral link: `https://your-site.com?ref=affiliate-slug`
4. Affiliates can view their own public dashboard via a share link

When a visitor arrives via a referral link and later converts, the affiliate is automatically credited.

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `JWT_SECRET` | Yes | — | Random hex string for signing auth tokens |
| `JWT_EXPIRY` | No | `7d` | Auth token expiry duration |
| `NEXT_PUBLIC_APP_URL` | Yes | — | Public URL of your Widgetsflow Analytics instance |
| `DATABASE_PATH` | VPS | `./data/analytics.db` | Path to SQLite database file |
| `DATABASE_DRIVER` | Cloudflare | — | Set to `d1` on Cloudflare Workers |
| `ALLOW_REGISTRATION` | No | `false` | `true` = anyone can sign up (multi-tenant) |
| `CRON_SECRET` | Cloudflare | — | Secret for protecting cron endpoints |
| `APP_ENCRYPTION_KEY` | Cloudflare | — | Encrypts GSC/Stripe credentials in DB (Wrangler secret) |
| `NEXT_PUBLIC_APP_NAME` | No | `Widgetsflow Analytics` | Name in the nav and page titles (build time) |

## Database

### SQLite (VPS / Railway / local) — upstream default

Widgetsflow Analytics uses SQLite with WAL mode. The database file lives at `DATABASE_PATH` and includes automatic migrations.

**Backup:**

```bash
cp ./data/analytics.db ./data/analytics-backup-$(date +%Y%m%d).db
```

### Cloudflare D1

Schema lives in `d1/migrations/`. Apply with:

```bash
npx wrangler d1 migrations apply traffic-source-db --remote
```

**Export backup:**

```bash
npx wrangler d1 export traffic-source-db --remote --output=backup.sql
```

All users share one D1 database; **sites, analytics, and affiliates are scoped by `user_id`** so accounts cannot read each other’s data.

## Project Structure

```
├── d1/migrations/              # D1 schema (Cloudflare edition)
├── wrangler.jsonc              # Cloudflare Worker + D1 bindings
├── open-next.config.ts         # OpenNext for Workers
├── DEPLOY.md                   # Cloudflare deployment guide
├── ATTRIBUTION.md              # Upstream credit & fork changelog
├── public/
│   └── t.js                    # Tracking script (served to client sites)
├── scripts/
│   ├── deploy.sh               # Zero-downtime VPS deploy (upstream)
│   └── codemod-async-db.mjs    # D1 migration helpers
├── src/
│   ├── components/             # React components
│   ├── contexts/               # Auth, DateRange, Theme contexts
│   ├── hooks/                  # useAnalytics, custom hooks
│   ├── instrumentation.js      # Background sync (Node only; skipped on D1)
│   ├── lib/
│   │   ├── database/           # SQLite + D1 adapters (Cloudflare fork)
│   │   ├── background-task.js  # ctx.waitUntil helper (Workers)
│   │   ├── registration.js     # ALLOW_REGISTRATION helper
│   │   ├── db.js               # Database connection
│   │   ├── analytics.js        # Analytics query logic
│   │   ├── auth.js             # JWT & password helpers
│   │   ├── stripe-sync.js      # Stripe payment polling
│   │   └── withAuth.js         # Auth middleware for API routes
│   ├── pages/
│   │   ├── api/                # API routes (collect, auth, analytics, cron)
│   │   ├── analytics/          # Dashboard pages
│   │   └── sites/              # Site management
│   └── styles/                 # SASS stylesheets
├── data/                       # SQLite database directory (VPS)
├── .dev.vars.example           # Local Workers preview secrets template
└── .env.local                  # VPS environment config
```

## npm scripts

| Script | Target |
|--------|--------|
| `npm run dev` | Local Next.js (SQLite) |
| `npm run build` / `npm start` | VPS / Railway production |
| `npm run deploy` | **Cloudflare** — OpenNext build + `wrangler deploy` |
| `npm run preview` | Local Workers runtime + D1 |

## Configuration privacy

Do **not** commit `wrangler.jsonc` or `.dev.vars` — they contain your domain, D1 database ID, and secrets. Use `wrangler.jsonc.example` as a template (both are gitignored or example-only).

## License

MIT. See [LICENSE](./LICENSE). Copyright (c) 2026 Muhammad Junaid (Widgetsflow); portions copyright (c) Mohd Danish, from the original traffic-source project, also MIT.

Originally based on [traffic-source](https://github.com/mddanishyusuf/traffic-source) by Mohd Danish (MIT).
