/**
 * Visits to a product's local or preview copy are our own testing, not traffic.
 * The tracker is often on those copies too, so the collector leaves them out.
 */
const LOCAL = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?)$|\.(localhost|local|test)$/;
const PREVIEW = /\.(pages|workers)\.dev$/;

const bare = (value) =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, '');

/**
 * True when `hostname` is a local or Cloudflare preview copy. A product whose own
 * address is a preview host (before its domain is bought) still counts there.
 */
export function isTestCopy(hostname, siteDomain) {
  const host = bare(hostname);
  if (!host || host === bare(siteDomain)) return false;
  return LOCAL.test(host) || PREVIEW.test(host);
}
