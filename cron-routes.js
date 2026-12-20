/**
 * Which API routes each Cloudflare Cron Trigger runs, and how.
 *
 * Kept apart from worker-entry.js (which imports the OpenNext build) so it
 * can be tested. A schedule may run several routes, one after another: the
 * account has a small cron-trigger allowance, so new jobs share a schedule
 * instead of adding one. Must match "triggers.crons" in wrangler.jsonc.
 */
export const CRON_ROUTES = {
	// Search Console every 6h (syncAllConnections skips sites synced in the last
	// 12h, so a missed run heals quickly), then Stripe payments → conversions
	// (each product reads from its last good run, so a missed run heals too).
	"0 */6 * * *": ["/api/cron/gsc-sync", "/api/cron/stripe-sync"],
	// Bing keyword and page stats refresh weekly. A daily pull is enough.
	"15 4 * * *": ["/api/cron/bing-sync"],
	// Google Analytics 4 daily reports. GA4 finishes processing a day within ~24h.
	// Then Growth: Google updates, site checks, index, links, listings, AI prompts.
	// Then Reports: finished Managed Agent runs (the SEO audit runs Mondays 09:00
	// PKT = 04:00 UTC, so Monday's import at 05:45 UTC / 10:45 PKT picks it up;
	// already-imported runs are skipped, so the daily run is cheap).
	"45 5 * * *": ["/api/cron/ga4-sync", "/api/cron/growth-sync", "/api/cron/reports-import"],
	// App Store and Google Play. Apple's daily sales report is ready by ~8am
	// Pacific (16:00 UTC); Play Console files land a few days late anyway.
	// Then ASO: App Store keyword ranks and listings.
	"30 17 * * *": ["/api/cron/apps-sync", "/api/cron/aso-sync"],
};

/** The routes for a schedule. Cloudflare sometimes hands the cron back in a
 * normalized form that no longer matches the key; with a single schedule,
 * run that one rather than nothing. */
export function routesFor(cron, routes = CRON_ROUTES) {
	const hit = routes[cron];
	if (hit) return { paths: [].concat(hit), matched: true };
	const all = Object.entries(routes);
	if (all.length === 1) return { paths: [].concat(all[0][1]), matched: false };
	return { paths: [], matched: false };
}

/**
 * Run a schedule's routes in order through `fetchFn` (OpenNext's fetch, so
 * each request gets the D1 context). One route failing doesn't stop the next.
 */
export async function runCron(cron, { fetchFn, env = {}, ctx, routes = CRON_ROUTES, log = console } = {}) {
	const { paths, matched } = routesFor(cron, routes);
	if (!paths.length) {
		log.error(`[cron] no route for schedule "${cron}"`);
		return [];
	}
	if (!matched) log.error(`[cron] schedule "${cron}" did not match; running ${paths.join(", ")}`);

	const base = env.NEXT_PUBLIC_APP_URL || "https://analytics.widgetsflow.com";
	const results = [];
	for (const path of paths) {
		const request = new Request(new URL(path, base).toString(), {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(env.CRON_SECRET ? { "x-cron-secret": env.CRON_SECRET } : {}),
			},
			body: "{}",
		});
		try {
			const response = await fetchFn(request, env, ctx);
			const body = await response.text();
			log.log(`[cron] ${path} -> ${response.status} ${body.slice(0, 500)}`);
			results.push({ path, status: response.status });
		} catch (err) {
			log.error(`[cron] ${path} failed:`, err?.message || err);
			results.push({ path, error: err?.message || String(err) });
		}
	}
	return results;
}
