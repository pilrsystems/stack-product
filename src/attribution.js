/* ─────────────────────────────────────────────
   Where the buyer came from. Shopify cannot see this: checkout is a draft order on
   checkout.pilrsystems.com, so it is saved here in a first-party cookie (30 days) and
   /api/checkout copies it onto the draft order (netlify/functions/attribution.mjs).

   The cookie is written only on an "arrival": the first visit, a link with utm_ values,
   or a visit from another website. Moving between our own pages, and coming back
   directly, leave it as it was.
     - utm_ values: a new value replaces the saved one; a missing or empty one never does.
     - referrer and landing_page: describe the latest arrival.
──────────────────────────────────────────────── */
const COOKIE = 'pilr_attribution'
const MAX_AGE = 60 * 60 * 24 * 30
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']
// Length limits keep the whole cookie under the browser's 4 KB limit.
const UTM_MAX = 150
const URL_MAX = 500

function readCookie() {
  const found = document.cookie.split('; ').find((c) => c.startsWith(COOKIE + '='))
  if (!found) return null
  try { return JSON.parse(decodeURIComponent(found.slice(COOKIE.length + 1))) } catch (_) { return null }
}

// Our own pages, including checkout.pilrsystems.com (coming back from checkout is not a new arrival).
function isOwnSite(url) {
  try {
    const host = new URL(url).hostname
    return host === location.hostname || host === 'pilrsystems.com' || host.endsWith('.pilrsystems.com')
  } catch (_) { return false }
}

// Cut to length without leaving half of a two-part character (which cannot be encoded).
const clip = (text, max) => String(text).slice(0, max).replace(/[\uD800-\uDBFF]$/, '')

try {
  const params = new URLSearchParams(location.search)
  const utms = {}
  for (const key of UTM_KEYS) {
    const value = clip((params.get(key) || '').trim(), UTM_MAX)
    if (value) utms[key] = value
  }
  const referrer = document.referrer && !isOwnSite(document.referrer) ? document.referrer : ''
  const saved = readCookie()

  if (!saved || referrer || Object.keys(utms).length) {
    const next = { ...saved, ...utms, referrer: clip(referrer, URL_MAX), landing_page: clip(location.href, URL_MAX) }
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = `${COOKIE}=${encodeURIComponent(JSON.stringify(next))}; Path=/; Max-Age=${MAX_AGE}; SameSite=Lax${secure}`
  }
} catch (_) { /* tracking must never break a page */ }
