// Reads the cookies written by src/attribution.js. Only used as a FALLBACK now: checkout reads the browser's own copy
// first (public/pilr-source.js). The cookies come from the browser, so only known keys are taken, as short text.
const COOKIE = 'pilr_attribution'
const SRC_COOKIE = 'pilr_src'
const KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'referrer', 'landing_page']
const VALUE_MAX = 500

function readJson(cookieHeader, name) {
  const found = String(cookieHeader || '').split(/;\s*/).find((c) => c.startsWith(name + '='))
  if (!found) return null
  try { return JSON.parse(decodeURIComponent(found.slice(name.length + 1))) } catch (_) { return null }
}

export function attributionAttributes(cookieHeader) {
  const saved = readJson(cookieHeader, COOKIE)
  return KEYS.flatMap((key) => {
    const value = saved && typeof saved[key] === 'string' ? saved[key].trim().slice(0, VALUE_MAX) : ''
    return value ? [{ key, value }] : []
  })
}

// The last click (l) and the Meta ad (d), as short text only.
const SRC_KEYS = { l: ['s', 'm', 'c', 'n', 'e', 'i', 'r', 'p'], d: ['n', 'e', 'c', 'i', 's'] }
export function attributionSource(cookieHeader) {
  const saved = readJson(cookieHeader, SRC_COOKIE)
  const out = {}
  for (const part of ['l', 'd']) {
    const from = saved && saved[part]
    if (!from || typeof from !== 'object') continue
    const clean = {}
    for (const key of SRC_KEYS[part]) if (typeof from[key] === 'string' && from[key].trim()) clean[key] = from[key].trim().slice(0, 150)
    if (part === 'l' && from.f === 1) clean.f = 1
    if (typeof from.t === 'number' && from.t > 0) clean.t = from.t
    if (Object.keys(clean).length) out[part] = clean
  }
  return out
}
