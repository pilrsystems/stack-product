/* Shopify's local prices, for GET /api/prices. Needs SHOPIFY_STORE_DOMAIN, SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET. */

// Settings come from Netlify's process.env, or from Cloudflare's env (set by functions/api/*.js).
const ENV = () => globalThis.__ENV || (typeof process !== 'undefined' && process.env ? process.env : {})

import '../../public/pilr-pricing.js'   // sets globalThis.PilrPricing: the same prices, tiers and rounding as the site

const ADMIN_API_VERSION = '2024-10'
const TOKEN_REFRESH_BUFFER_MS = 60_000

// Shopify variant IDs (numeric) for each product.
const VARIANT_ID = {
  'pill-pod':   '51750564724961',  // Small Pill Pod
  'hybrid-pod': '51750542541025',  // Large Pill Pod
  'powder-pod': '51750522618081',  // Powder Pod
  scooper:      '51750588547297',  // Travel Scooper
  lid:          '51750601097441',  // Single Lid
}
const PRICING = () => globalThis.PilrPricing

let cachedToken = null
let cachedTokenExpiresAt = 0

async function getAccessToken(domain) {
  if (cachedToken && Date.now() < cachedTokenExpiresAt - TOKEN_REFRESH_BUFFER_MS) return cachedToken
  const clientId = ENV().SHOPIFY_CLIENT_ID
  const clientSecret = ENV().SHOPIFY_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('Shopify Admin API is not configured')
  const res = await fetch(`https://${domain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
  })
  const raw = await res.text()
  let payload = {}
  try { payload = JSON.parse(raw) } catch (_) { /* not JSON */ }
  if (!res.ok || !payload.access_token) throw new Error('Shopify token exchange failed: HTTP ' + res.status + ' ' + raw.replace(/\s+/g, ' ').slice(0, 160))
  cachedToken = payload.access_token
  cachedTokenExpiresAt = Date.now() + payload.expires_in * 1000
  return cachedToken
}

// Shopify's own local prices (what its checkout will charge) for ONE country, for the site to show.
// Returns { currency: 'CAD', prices: { 'pill-pod': 35, ..., 'classic-stack': 99 } } or throws.
export async function getLocalPrices(country) {
  const cc = String(country || '').toUpperCase()
  if (!/^[A-Z]{2}$/.test(cc)) throw new Error('bad country')
  const domain = ENV().SHOPIFY_STORE_DOMAIN
  if (!domain) throw new Error('missing SHOPIFY_STORE_DOMAIN')
  const token = await getAccessToken(domain)
  const ids = { ...VARIANT_ID }
  const fields = Object.entries(ids).map(([key, vid]) =>
    `${key.replace(/-/g, '_')}: productVariant(id: "gid://shopify/ProductVariant/${vid}") { contextualPricing(context: { country: ${cc} }) { price { amount currencyCode } } }`)
  const res = await fetch(`https://${domain}/admin/api/${ADMIN_API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query: `{ ${fields.join('\n')} }` }),
  })
  const payload = await res.json()
  if (!res.ok || payload.errors) throw new Error('prices failed: ' + JSON.stringify(payload.errors || {}).slice(0, 300))
  const prices = {}
  let currency = null
  for (const [alias, v] of Object.entries(payload.data || {})) {
    const cp = v && v.contextualPricing && v.contextualPricing.price
    if (!cp) continue
    currency = currency || cp.currencyCode
    prices[alias.replace(/_/g, '-')] = Number(cp.amount)
  }
  if (!currency) throw new Error('no prices for ' + cc)
  if (PRICING().POD_IDS.every((id) => prices[id] > 0)) prices['classic-stack'] = PRICING().pods({ 'pill-pod': 1, 'hybrid-pod': 1, 'powder-pod': 1 }, prices, currency).total
  return { currency, prices }
}
