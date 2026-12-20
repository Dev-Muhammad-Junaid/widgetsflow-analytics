/**
 * Chrome Web Store listings. Google has no API for an extension's user count
 * or ratings, so the public listing page is read once a day, the same page
 * anyone sees. Its header reads, in order: the average rating, "N ratings",
 * then the user count and "users".
 */
import { fetchWithLimits } from './rate-limit';

const PAGE = (id) => `https://chromewebstore.google.com/detail/${id}?hl=en`;

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** "1,234" → 1234, "10K+" → 10000, "1.2M" → 1200000. */
export function parseCount(text) {
  const m = String(text || '').replace(/,/g, '').trim().match(/^(\d+(?:\.\d+)?)\s*([KkMm])?\+?$/);
  if (!m) return null;
  const mult = m[2] ? (m[2].toLowerCase() === 'k' ? 1000 : 1000000) : 1;
  return Math.round(Number(m[1]) * mult);
}

/** The numbers on a listing page, or null if it is not a listing (removed, renamed layout). */
export function parseChromeListing(html) {
  const text = decodeEntities(String(html || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '|').replace(/<[^>]+>/g, '|'))
    .replace(/\s*\|[\s|]*/g, '|');
  const title = String(html || '').match(/<meta property="og:title" content="([^"]+)"/i);
  const name = title ? decodeEntities(title[1]).replace(/\s*-\s*Chrome Web Store\s*$/i, '').trim() : null;

  const image = String(html || '').match(/<meta property="og:image" content="(https:\/\/lh3\.googleusercontent\.com\/[^"]+)"/i);
  const users = text.match(/\|([\d,.]+[KkMm]?\+?)\|users?\|/);
  const count = text.match(/\|([\d,.]+[KkMm]?\+?) ratings?\|/);
  const average = text.match(/\|(\d(?:\.\d)?)\|Ratings are updated daily/);
  const version = text.match(/\|Version\|([^|]{1,40})\|/);
  if (!name && !users && !count) return null;
  return {
    name,
    icon: image ? decodeEntities(image[1]) : null,
    users: users ? parseCount(users[1]) : null,
    ratingCount: count ? parseCount(count[1]) : 0,
    ratingAvg: average ? Number(average[1]) : null,
    version: version ? version[1].trim() : null,
  };
}

export async function fetchChromeListing(extensionId) {
  const res = await fetchWithLimits(
    'chrome_web_store',
    PAGE(extensionId),
    { headers: { 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': 'Mozilla/5.0 (compatible; WidgetsflowAnalytics/1.0)' } },
    { retries: 1 }
  );
  if (res.status === 404) throw new Error(`Chrome Web Store has no listing for ${extensionId}.`);
  if (!res.ok) throw new Error(`Chrome Web Store answered HTTP ${res.status}`);
  const listing = parseChromeListing(await res.text());
  if (!listing) throw new Error('Could not read the Chrome Web Store listing. Its page layout may have changed.');
  return listing;
}
