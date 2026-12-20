# example.com SEO audit: 2026-12-15

Run date: 2026-12-15 (UTC). Previous run: 2026-12-08. Data: analytics agent API, live crawl of 12 sitemap URLs.

## 1. Summary

The site is in good shape: all 12 sitemap URLs return 200. Clicks fell on **one page**, and old root-level URLs still get visits. See https://example.com/blog/ for the posts.

## 2. Fix this week

**1. Win back clicks on the main page.** https://example.com/blog/top-post/
- What is wrong: the title misses the most-searched wording.
- Fix: Change <title> to "Top Post: The Checklist" (23 chars).

**2. Redirect the old root-level post URLs that now 404.**
- Fix: one redirect rule for /<slug> → /blog/<slug>/.

<script>alert('x')</script>

[click me](javascript:alert(1))

## 4. Changes since last run (2026-12-08)

- **Fixed:** none.
- **New issues (3):**
  - legacy_url_404: 2
  - title_too_long: 1

## 5. Speed (PageSpeed Insights, mobile)

| Page | Perf | SEO | LCP (ms) |
|---|---|---|---|
| / | 100 | 100 | 1201 |

## 6. All findings

### decaying_page_low_ctr (1)

| URL | Severity | Status | First seen | GSC 28d | PV 28d | Detail | Fix |
|---|---|---|---|---|---|---|---|
| https://example.com/blog/top-post/ | high | new | 2026-12-15 | 100 / 10349 | 202 | Clicks 183 -> 102 at a steady position. | Change <title> to "Top Post: The Checklist". |

### legacy_url_404 (2)

| URL | Severity | Status | First seen | GSC 28d | PV 28d | Detail | Fix |
|---|---|---|---|---|---|---|---|
| https://example.com/old-post | medium | new | 2026-12-15 | - | 4 | /old-post returns 404 but gets visits. | 301 /old-post to /blog/old-post/. |
| https://example.com/another-post | medium | new | 2026-12-15 | - | 3 | /another-post returns 404 but gets visits. | 301 /another-post to /blog/another-post/. |

### title_too_long (1)

| URL | Severity | Status | First seen | GSC 28d | PV 28d | Detail | Fix |
|---|---|---|---|---|---|---|---|
| https://example.com/services/ | low | open | 2026-12-08 | 1 / 40 | 6 | Title is 71 characters. | Shorten to under 60 characters. |

## 7. Coverage

- Pages crawled: 12.
