// Reads the cookie written by src/attribution.js and turns it into draft-order customAttributes.
// The cookie comes from the browser, so only these keys are taken, as short text. Empty ones are skipped.
const COOKIE = 'pilr_attribution'
const KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'referrer', 'landing_page']
const VALUE_MAX = 500

export function attributionAttributes(cookieHeader) {
  const found = String(cookieHeader || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))
  if (!found) return []
  let saved
  try { saved = JSON.parse(decodeURIComponent(found.slice(COOKIE.length + 1))) } catch (_) { return [] }
  return KEYS.flatMap((key) => {
    const value = saved && typeof saved[key] === 'string' ? saved[key].trim().slice(0, VALUE_MAX) : ''
    return value ? [{ key, value }] : []
  })
}
