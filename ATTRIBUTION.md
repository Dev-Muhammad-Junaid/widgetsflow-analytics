# Attribution

## Upstream project

Widgetsflow Analytics is originally based on [traffic-source](https://github.com/mddanishyusuf/traffic-source) by Mohd Danish (SuperDevPro team), and has since been extended well beyond it.

- **Original repo:** https://github.com/mddanishyusuf/traffic-source  
- **Original license:** MIT. The original copyright notice is kept in [LICENSE](./LICENSE).

Use the upstream repository if you want the stock VPS/Railway + SQLite deployment without Cloudflare-specific changes.

## Cloudflare edition

Deploy your own instance — see [DEPLOY.md](./DEPLOY.md). There is no bundled demo or hosted analytics service in this codebase.

### Additions in the Cloudflare edition

| Area | Upstream | Cloudflare edition |
|------|----------|-----------|
| Hosting | VPS, Railway, Node `npm start` | **Cloudflare Workers** via OpenNext |
| Database | SQLite file (`better-sqlite3`) | **Cloudflare D1** + optional SQLite for local dev |
| Background jobs | `setInterval` in `instrumentation.js` | **HTTP cron** + `ctx.waitUntil()` on Workers |
| GSC backfill | Fire-and-forget after link | **`waitUntil`** + `/api/cron/gsc-sync` |
| Registration | First user only | Configurable **`ALLOW_REGISTRATION`** (multi-tenant) |
| Encryption key | `data/.appkey` on disk | **`APP_ENCRYPTION_KEY`** Wrangler secret on Cloudflare |
| Deploy | PM2 / Railway | `npm run deploy` (Wrangler) — see [DEPLOY.md](./DEPLOY.md) |

The tracking core, Stripe conversion sync, affiliates and the first GSC UI come from the original traffic-source; Cloudflare support is added here without replacing the original VPS/SQLite deployment path.
