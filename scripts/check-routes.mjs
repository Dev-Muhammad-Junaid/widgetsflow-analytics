#!/usr/bin/env node
/**
 * Stops a deploy that would take a tracker hostname offline.
 *
 * A Worker deploy replaces its custom domains with the ones in wrangler.jsonc.
 * That file is git-ignored, so a copy that misses a hostname looks fine, and
 * the deploy removes the hostname and its DNS record. If the config serves one
 * host of a group in tracker-hosts.json, it must serve all of them; configs
 * that serve none (someone else's install) pass.
 *
 *   node scripts/check-routes.mjs [path/to/wrangler.jsonc]
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** JSON with // and block comments and trailing commas, leaving strings alone. */
export function parseJsonc(text) {
  const noComments = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, str) => str ?? '');
  return JSON.parse(noComments.replace(/("(?:\\.|[^"\\])*")|,(\s*[}\]])/g, (_, str, end) => str ?? end));
}

export function routeHosts(config) {
  const routes = [...(config.routes || []), ...(config.route ? [config.route] : [])];
  return routes.map((r) => String(typeof r === 'string' ? r : r.pattern || '').split('/')[0].toLowerCase()).filter(Boolean);
}

/** Hosts the config should serve but does not. */
export function missingHosts(config, groups) {
  const have = new Set(routeHosts(config));
  return groups.filter((g) => g.some((h) => have.has(h))).flatMap((g) => g.filter((h) => !have.has(h)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2] || 'wrangler.jsonc';
  if (!existsSync(file)) {
    console.error(`${file} not found. Copy wrangler.jsonc.example and fill it in.`);
    process.exit(1);
  }
  const { groups } = JSON.parse(readFileSync(new URL('../tracker-hosts.json', import.meta.url), 'utf8'));
  const missing = missingHosts(parseJsonc(readFileSync(file, 'utf8')), groups);
  if (missing.length) {
    console.error(`Deploy stopped: ${file} does not list ${missing.join(', ')}.`);
    console.error('Deploying now would remove that hostname and stop the product that uses it from recording visits.');
    console.error('Add to "routes":');
    for (const h of missing) console.error(`  { "pattern": "${h}", "custom_domain": true }`);
    process.exit(1);
  }
  console.log('Tracker hostnames: all in wrangler.jsonc.');
}
