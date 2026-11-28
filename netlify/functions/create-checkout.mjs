/* ─────────────────────────────────────────────
   POST /api/checkout  (Netlify Function, ESM/v2 format)

   Turns the site cart into a Shopify DRAFT ORDER and returns the Shopify payment
   page for it:  { "url": "https://…/invoices/…" }

   The browser only sends WHAT is in the cart ({ items: [{ id, quantity }] }).
   Every price is worked out here, from the same rules the site cart uses, so a
   tampered browser cart cannot lower a price.

   This is the ROLLBACK checkout (CHECKOUT_MODE=draft, and the automatic fallback). Shopify's own checkout is
   the normal one (public/pilr-storefront.js). Both use the same prices:
     - Pods: tier discount by combined pod count, worked out by public/pilr-pricing.js and sent as exact amounts.
     - Free lid (1 per 3 pods, rounded up) and free scooper (with a Powder Pod): sent as 100%-off lines.
     - Paid scoopers and lids at full price. Free shipping on every order.

   SWITCHED OFF by default: set CHECKOUT_ENABLED=true in Netlify to turn it on.
   While it is off the endpoint answers 503 and the site keeps showing its
   "checkout will be available soon" message.

   Needs: SHOPIFY_STORE_DOMAIN, SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET (same as
   claim-review.mjs) and the write_draft_orders scope on the Shopify app.

   STATUS: written but NOT yet tested against the live store.
──────────────────────────────────────────────── */

// Settings come from Netlify's process.env, or from Cloudflare's env (set by functions/api/*.js).
const ENV = () => globalThis.__ENV || (typeof process !== 'undefined' && process.env ? process.env : {})

import '../../public/pilr-pricing.js'   // sets globalThis.PilrPricing: the same prices, tiers and rounding as the site
import { countOrders } from './preorder-count.mjs'
import { RATES, currencyForCountry, isKnownCountry } from './currency.mjs'
import { attributionAttributes } from './attribution.mjs'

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

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': ENV().SITE_ORIGIN || '*',
    },
  })
}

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

// Reads { items: [{ id, quantity }] } and returns total quantity per product. A Full Stack (from a page loaded
// before this version) is one of each pod. Free-gift ids from such a page count only beyond their free allowance.
export function normaliseCart(body) {
  const qty = { 'pill-pod': 0, 'hybrid-pod': 0, 'powder-pod': 0, scooper: 0, lid: 0 }
  const old = { stacks: 0, singles: 0, freeScooper: 0, freeLid: 0 }
  const items = body && Array.isArray(body.items) ? body.items : []
  for (const it of items) {
    const n = Math.floor(Number(it && it.quantity))
    if (!Number.isFinite(n) || n < 1 || n > 99) continue
    const id = String(it.id)
    if (id === 'classic-stack') { old.stacks += n; for (const pod of PRICING().POD_IDS) qty[pod] += n }
    else if (PRICING().POD_IDS.includes(id)) { qty[id] += n; old.singles += n }
    else if (id === 'travel-scooper') qty.scooper += n
    else if (id === 'single-lid') qty.lid += n
    else if (id === 'travel-scooper-free') old.freeScooper += n
    else if (id === 'single-lid-free') old.freeLid += n
  }
  qty.scooper += Math.max(0, old.freeScooper - 1)
  qty.lid += Math.max(0, old.freeLid - Math.max(1, old.stacks + Math.ceil(old.singles / 3)))
  return qty
}

// Builds the Shopify draft-order line items. prices/currency: unit prices the order will be charged in (USD unless
// the shopper's local prices are used). Returns { lines, subtotal }.
// Each line: { variantId (gid), quantity, appliedDiscount?, priceOverride? }
export function buildLines(qty, prices, currency, variants = VARIANT_ID) {
  const local = prices || PRICING().USD
  const cur = currency || 'USD'
  const gid = (key) => `gid://shopify/ProductVariant/${variants[key]}`
  const override = (key) => (prices ? { priceOverride: { amount: String(local[key]), currencyCode: cur } } : {})
  const priced = PRICING().pods(qty, local, cur)
  const lines = []
  let subtotal = priced.total

  for (const id of PRICING().POD_IDS) {
    if (!qty[id]) continue
    const line = { variantId: gid(id), quantity: qty[id], ...override(id) }
    // A fixed amount per unit, so the order matches the site and Shopify's checkout to the cent.
    if (priced.lines[id].off > 0) line.appliedDiscount = { title: `${priced.percent}% off ${priced.count} pods`, valueType: 'FIXED_AMOUNT', value: priced.lines[id].off, amountWithCurrency: { amount: String(priced.lines[id].off), currencyCode: cur } }
    lines.push(line)
  }

  const gifts = PRICING().gifts(qty)
  for (const [key, title] of [['scooper', 'Free Travel Scooper'], ['lid', 'Free Single Lid']]) {
    if (gifts[key]) lines.push({ variantId: gid(key), quantity: gifts[key], ...override(key), appliedDiscount: { title, valueType: 'PERCENTAGE', value: 100 } })
    if (qty[key]) { lines.push({ variantId: gid(key), quantity: qty[key], ...override(key) }); subtotal += local[key] * qty[key] }
  }

  return { lines, subtotal: Math.round(subtotal * 100) / 100 }
}

// Promo codes. Shopify does not let a customer type a code on a draft order's payment page, so the
// code is checked here and sent to Shopify as a discount on the whole order. It comes off AFTER all the
// other pricing above (pod tiers, the Full Stack price), so it stacks on top of them.
// FIRST1000: 20% off the whole order, for the first 1,000 orders (the same count as the pre-order counter).
// "One use per customer" is not enforced yet: this code never sees who the customer is.
const PROMOS = { FIRST1000: { percent: 20 } }

export async function checkPromo(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase()
  const promo = PROMOS[code]
  if (!promo) return { valid: false, message: 'That code is not valid.' }
  try {
    const claimed = await countOrders()
    const goal = Number(ENV().PREORDER_GOAL) || 1000
    if (claimed >= goal) return { valid: false, message: 'Sorry, this code has reached its limit.' }
  } catch (err) {
    console.error('promo: could not count orders, allowing the code', err && err.message)
  }
  return { valid: true, code, percent: promo.percent }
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

export default async (req) => {
  if (ENV().CHECKOUT_ENABLED !== 'true') return json(503, { error: 'checkout not enabled' })
  if (req.method !== 'POST') return json(405, { error: 'POST only' })

  let body
  try { body = await req.json() } catch (_) { return json(400, { error: 'bad request' }) }
  const qty = normaliseCart(body)
  const usd = buildLines(qty)
  if (!usd.lines.length) return json(400, { error: 'empty cart' })

  // Where the buyer came from (UTM values, referrer, landing page), from the site's first-party cookie.
  const attribution = attributionAttributes(req.headers.get('cookie'))

  // Shopper's currency / country (from the site's currency picker). Anything unknown falls back to US dollars.
  const currency = body && RATES[body.currency] && body.currency !== 'USD' ? body.currency : null
  const marketCountry = currency && /^[A-Za-z]{2}$/.test(String(body.country || '')) ? String(body.country).toUpperCase() : null
  // The checkout opens with the country already selected, for US orders only. Shopify refuses a country-only address
  // on a Managed Markets (non-US) order ("Add customer's email, shipping phone number, and shipping address"), so other countries are not sent.
  const addressCountry = body && String(body.country).toUpperCase() === 'US' ? 'US' : null

  let promo = null
  if (body && body.code) {
    promo = await checkPromo(body.code)
    if (!promo.valid) return json(400, { error: 'promo invalid', message: promo.message })
  }

  try {
    const domain = ENV().SHOPIFY_STORE_DOMAIN
    if (!domain) throw new Error('missing SHOPIFY_STORE_DOMAIN')
    const token = await getAccessToken(domain)
    // Price every line at Shopify's own market price for the shopper's country, so the first checkout screen already shows
    // the same amounts as the site (without this Shopify converts USD at a plain rate, then reprices once an address is entered).
    let localOrder = null
    if (marketCountry) {
      try {
        const local = await getLocalPrices(marketCountry)
        if (local.currency === currency) localOrder = buildLines(qty, local.prices, currency)
      } catch (err) { console.error('local price override skipped', err && err.message) }
    }
    const create = async (useCurrency) => {
    // Discounts are exact amounts, so they must be in the same currency as the prices: without local prices, bill in US dollars.
    const order = useCurrency && localOrder ? localOrder : usd
    const orderCurrency = order === localOrder ? currency : 'USD'
    const codeOff = promo ? PRICING().codeDiscount(order.subtotal, promo.percent, orderCurrency) : 0
    const res = await fetch(`https://${domain}/admin/api/${ADMIN_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({
        query: `mutation Create($input: DraftOrderInput!) {
          draftOrderCreate(input: $input) {
            draftOrder { id invoiceUrl shippingAddress { countryCodeV2 } totalPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } } subtotalPriceSet { presentmentMoney { amount } } totalTaxSet { presentmentMoney { amount } } lineItems(first: 20) { nodes { title quantity originalUnitPriceSet { presentmentMoney { amount currencyCode } } discountedTotalSet { presentmentMoney { amount } } } } }
            userErrors { field message }
          }
        }`,
        variables: {
          input: {
            lineItems: order.lines,
            tags: promo ? ['preorder', 'promo-' + promo.code.toLowerCase()] : ['preorder'],
            ...(codeOff ? { appliedDiscount: { title: promo.code, description: promo.percent + '% off your order', valueType: 'FIXED_AMOUNT', value: codeOff, amountWithCurrency: { amount: String(codeOff), currencyCode: orderCurrency } } } : {}),
            // No shipping line is added here: Shopify picks the shipping rate from the address the customer enters at checkout
            // (free shipping for the US is a rate in Shopify's shipping settings; Managed Markets prices every other country).
            // A line added here would stay on the order whatever country the customer switches to.
            note: 'Pre-order placed on the pilr site',
            ...(attribution.length ? { customAttributes: attribution } : {}),
            ...(order === localOrder ? { presentmentCurrencyCode: currency } : {}),
            ...(order === localOrder && marketCountry ? { marketRegionCountryCode: marketCountry } : {}),
            ...(addressCountry ? { shippingAddress: { countryCode: addressCountry } } : {}),
          },
        },
      }),
    })
    const payload = await res.json()
    const result = payload && payload.data && payload.data.draftOrderCreate
    const url = result && result.draftOrder && result.draftOrder.invoiceUrl
    if (!res.ok || payload.errors || (result && result.userErrors && result.userErrors.length) || !url) {
      const detail = JSON.stringify(payload && (payload.errors || (result && result.userErrors)) || {}).slice(0, 600)
      console.error('draftOrderCreate failed', detail)
      throw new Error('draft order failed: HTTP ' + res.status + ' ' + detail)   // detail: temporary, for the first live test
    }
    return { url, result }
    }
    // If the shopper's currency is not enabled in Shopify (e.g. "Currency (MXN) is not enabled on this store"),
    // fall back to a US-dollar order so checkout still works.
    let made
    try { made = await create(true) } catch (err) {
      if (!localOrder) throw err
      console.error('currency checkout failed, retrying in USD', currency, err && err.message)
      made = await create(false)
    }
    const { url, result } = made
    // body.test: while the currency checkout is being tried out, also return what Shopify priced (no card is charged by creating a draft order).
    const draftOrderId = String(result.draftOrder.id || '').split('/').pop()   // gid://shopify/DraftOrder/123 -> 123
    return json(200, body && body.test ? { url, draftOrderId, priced: result.draftOrder } : { url, draftOrderId })
  } catch (err) {
    return json(500, { error: 'checkout unavailable', reason: err && err.message })   // reason: temporary, for the first live test
  }
}
