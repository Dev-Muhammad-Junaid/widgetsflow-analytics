import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, seedUserAndSite } from './helpers/db';
import { silence, indexCollapse, failingEngines, sourceHealth } from '@/lib/source-health';
import { isAccountHostPage, accountOnlyQueries, withoutAccountPages } from '@/lib/search-hosts';
import { missingHosts, parseJsonc, routeHosts } from '../scripts/check-routes.mjs';

const NOW = new Date('2026-12-22T12:00:00Z');

describe('silent tracker', () => {
  const base = { first: '2026-11-04 08:00:00', last: '2026-12-02 08:00:00' };

  it('flags a site that stopped, with its old pace', () => {
    expect(silence({ ...base, visits: 560 }, NOW)).toEqual({ since: '2 Dec 2026', days: 20, per_day: 20 });
  });

  it('waits longer for a quiet site and never fires within a day', () => {
    expect(silence({ ...base, visits: 7 }, NOW)).toBe(null); // 0.25 a day: about 5 expected
    expect(silence({ first: '2026-11-24 08:00:00', last: '2026-12-22 01:00:00', visits: 5000 }, NOW)).toBe(null);
    expect(silence({ first: null, last: null, visits: 0 }, NOW)).toBe(null);
  });
});

describe('Bing index collapse', () => {
  const rows = (list) => list.map((in_index, i) => ({ date: `d${i}`, in_index }));

  it('needs a real peak and three low days in a row', () => {
    expect(indexCollapse(rows([4, 6, 9, 15, 30, 50, 60]))).toEqual({ peak: 60, now: 4 });
    expect(indexCollapse(rows([0, 60, 60, 60, 60, 60, 60]))).toBe(null);
    expect(indexCollapse(rows([1, 1, 1, 4, 4, 4, 4]))).toBe(null);
    expect(indexCollapse(rows([1, 1, 60]))).toBe(null);
  });
});

describe('failing AI engines', () => {
  it('names an engine only when every active prompt failed', () => {
    const ai = {
      engines: [{ key: 'gemini', label: 'Gemini' }, { key: 'claude', label: 'Claude' }],
      prompts: [
        { active: 1, answers: [{ engine: 'gemini', error: 'quota' }, { engine: 'claude', error: null }] },
        { active: 1, answers: [{ engine: 'gemini', error: 'quota' }, { engine: 'claude', error: 'timeout' }] },
        { active: 0, answers: [{ engine: 'claude', error: 'old' }] },
      ],
    };
    expect(failingEngines(ai)).toEqual([{ label: 'Gemini', error: 'quota' }]);
    expect(failingEngines(null)).toEqual([]);
  });
});

describe('sourceHealth', () => {
  let db;
  let siteId;
  beforeEach(async () => {
    db = createTestDb();
    ({ siteId } = await seedUserAndSite(db, { domain: 'quiet.test' }));
  });

  it('reads both signals from the database and says nothing about a healthy site', async () => {
    const add = db.raw.prepare("INSERT INTO sessions (id, site_id, visitor_id, started_at, last_activity, entry_page) VALUES (?, ?, ?, ?, ?, '/')");
    for (let i = 0; i < 60; i++) {
      const at = new Date(Date.parse('2026-12-02T08:00:00Z') - i * 6 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
      add.run(`s${i}`, siteId, `v${i}`, at, at);
    }
    for (let i = 0; i < 20; i++) {
      const date = new Date(NOW.getTime() - i * 86400000).toISOString().slice(0, 10);
      db.raw.prepare('INSERT INTO bing_crawl (site_id, date, in_index) VALUES (?, ?, ?)').run(siteId, date, i < 4 ? 5 : 50);
    }
    const site = { id: siteId, kind: 'website' };
    const out = await sourceHealth(db, site, { ai: null }, NOW);
    expect(out.map((o) => o.section)).toEqual(['tracking', 'bing']);
    expect(out[0].text).toMatch(/^No visits recorded since 2 Dec 2026/);
    expect(out[1].text).toMatch(/5 of your pages in its index, down from 50/);
    db.raw.prepare('UPDATE bing_crawl SET in_index = 50').run();
    expect(await sourceHealth(db, site, { ai: null }, new Date('2026-12-02T20:00:00Z'))).toEqual([]);
  });
});

describe('sign-in subdomain in Search Console', () => {
  it('knows account hosts from product hosts', () => {
    expect(isAccountHostPage('https://clerk.example.com/v1')).toBe(true);
    expect(isAccountHostPage('https://accounts.example.co.uk/')).toBe(true);
    expect(isAccountHostPage('https://example.com/login')).toBe(false);
    expect(isAccountHostPage('https://docs.example.com/')).toBe(false);
    expect(isAccountHostPage('https://clerk.com/')).toBe(false); // the product itself
    expect(isAccountHostPage('not a url')).toBe(false);
  });

  it('drops only queries that never showed a product page', () => {
    const out = accountOnlyQueries([
      { query: 'bank check', page: 'https://clerk.example.com/' },
      { query: 'example', page: 'https://clerk.example.com/' },
      { query: 'example', page: 'https://example.com/' },
    ]);
    expect([...out]).toEqual(['bank check']);
  });

  it('takes the account share out of the daily totals, position included', () => {
    const totals = [{ date: 'a', clicks: 2, impressions: 100, position: 20 }, { date: 'b', clicks: 1, impressions: 10, position: 5 }];
    const out = withoutAccountPages(totals, [{ date: 'a', clicks: 0, impressions: 60, position: 10 }]);
    expect(out[0]).toMatchObject({ clicks: 2, impressions: 40, position: 35 });
    expect(out[1]).toEqual(totals[1]);
    expect(withoutAccountPages(totals, [{ date: 'b', clicks: 0, impressions: 50, position: 5 }])[1]).toMatchObject({ impressions: 0, position: 0 });
  });
});

describe('deploy guard', () => {
  const groups = [['a.example.com', 'b.example.com']];

  it('stops a config that dropped one host of a group', () => {
    const config = parseJsonc('{ // note\n "routes": [ { "pattern": "a.example.com", "custom_domain": true }, ], /* x */ "u": "https://x//y" }');
    expect(config.u).toBe('https://x//y');
    expect(routeHosts(config)).toEqual(['a.example.com']);
    expect(missingHosts(config, groups)).toEqual(['b.example.com']);
  });

  it('passes a full config and someone else’s install', () => {
    expect(missingHosts({ routes: ['a.example.com/*', { pattern: 'b.example.com' }] }, groups)).toEqual([]);
    expect(missingHosts({ routes: [{ pattern: 'stats.other.org' }] }, groups)).toEqual([]);
  });

  it('runs before every deploy', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(scripts.deploy).toMatch(/^node scripts\/check-routes\.mjs && /);
    expect(scripts.upload).toMatch(/^node scripts\/check-routes\.mjs && /);
  });
});
