// Same-origin Storefront API proxy: /api/2025-10/graphql.json and /api/unstable/graphql.json.
// Shopify sets its HTTP-only visitor cookies on the response, so they belong to this site, and the cart is
// created with the same visitor as the analytics events.
//
// Deliberately narrow: POST only, small body, and only the two requests the site makes (the cookie query and
// cartCreate). It holds no secrets: the public Storefront token comes from the browser, as before.
const UPSTREAM = 'https://pilr-2.myshopify.com'
const VERSIONS = ['2025-10', 'unstable']
const STOREFRONT_ID = '178229'   // the "Pilr Headless" storefront
const ALLOWED = [
  /^query ensureCookies \{ consentManagement \{/,
  /^mutation Create\(\$input: CartInput!\) \{ cartCreate\(input: \$input\) \{/,
]
const FORWARD = ['content-type', 'accept', 'accept-language', 'user-agent', 'origin', 'referer',
  'x-shopify-storefront-access-token', 'shopify-storefront-consent-management', 'x-shopify-visittoken', 'x-shopify-uniquetoken']
const TIMEOUT_MS = 8000

const refuse = (status, text, extra) => new Response(text, { status, headers: { 'Cache-Control': 'no-store', ...extra } })

export async function onRequest({ request, params }) {
  if (!VERSIONS.includes(params.version)) return refuse(404, 'Not found')
  if (request.method !== 'POST') return refuse(405, 'Method not allowed', { Allow: 'POST' })

  const body = await request.text()
  if (body.length > 16000) return refuse(413, 'Too large')
  let asked
  try { asked = JSON.parse(body) } catch (_) { return refuse(400, 'Not allowed') }
  if (!asked || typeof asked.query !== 'string' || asked.operationName || !ALLOWED.some((re) => re.test(asked.query))) return refuse(400, 'Not allowed')

  const headers = new Headers()
  FORWARD.forEach((h) => { const v = request.headers.get(h); if (v) headers.set(h, v) })
  // Only Shopify's own cookies go to Shopify.
  const cookies = (request.headers.get('cookie') || '').split(/;\s*/).filter((c) => /^_shopify_|^_tracking_consent=/.test(c))
  if (cookies.length) headers.set('cookie', cookies.join('; '))
  // Shopify must see the shopper's address (region, rate limits), not Cloudflare's.
  const ip = request.headers.get('cf-connecting-ip')
  if (ip) { headers.set('Shopify-Storefront-Buyer-IP', ip); headers.set('X-Forwarded-For', ip) }
  headers.set('Shopify-Storefront-Id', STOREFRONT_ID)

  let res, text
  try {
    res = await fetch(`${UPSTREAM}/api/${params.version}/graphql.json`, { method: 'POST', headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) })
    text = await res.text()
  } catch (_) { return refuse(502, 'Shopify did not answer') }

  const out = new Headers({ 'Cache-Control': 'no-store' })
  // server-timing carries the visitor and visit tokens that src/shopify-analytics.js reads.
  ;['content-type', 'server-timing'].forEach((h) => { const v = res.headers.get(h); if (v) out.set(h, v) })
  // Keep every cookie Shopify sets. Without Domain= they belong to the address the visitor is on.
  res.headers.getSetCookie().forEach((c) => out.append('Set-Cookie', c.replace(/;\s*domain=[^;]*/i, '')))
  return new Response(text, { status: res.status, headers: out })
}
