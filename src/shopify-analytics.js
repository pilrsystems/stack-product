/* ─────────────────────────────────────────────
   Shopify analytics for the headless storefront, for every visitor.

   1. Asks Shopify for its visitor cookies through our own proxy (functions/api/[version]/graphql.json.js).
      It is the same request hydrogen-react's useShopifyCookies({ fetchTrackingValues: true }) sends; that is a
      React hook and this site is not React.
   2. Reads the visitor and visit tokens with getTrackingValues().
   3. Sends page views, product views and add-to-carts with sendShopifyAnalytics.

   @shopify/hydrogen-react is pinned to 2026.1.2: its getTrackingValues() reads the tokens from the proxy's
   response. Newer versions need Shopify's consent script or the retired cookies, so test before upgrading.

   pilr-cart.js reports events by pushing to window.pilrShopifyQueue. pilr-storefront.js uses window.PilrShopify
   to put the visitor tokens on the cart request.
──────────────────────────────────────────────── */
import { sendShopifyAnalytics, getClientBrowserParameters, getTrackingValues, AnalyticsEventName } from '@shopify/hydrogen-react'

// THE consent switch. GA4 and Meta run without asking today, and so does this. When a consent banner is added,
// set this from the visitor's answer: false means no cookie request, no events, and the cart goes straight to Shopify.
const HAS_USER_CONSENT = true

const SHOP_ID = 'gid://shopify/Shop/81822679265'
const STOREFRONT_ID = '178229'                      // the "Pilr Headless" storefront
const EVENTS_DOMAIN = 'checkout.pilrsystems.com'    // the shop's own Shopify domain, which receives the events
const STOREFRONT_TOKEN = '9396df79576b2d44b767b40cdd0ebe8d' // public Storefront token (same as pilr-storefront.js)
const COOKIE_QUERY = 'query ensureCookies { consentManagement { cookies(visitorConsent:{}) { trackingConsentCookie cookieDomain shopifyUnique shopifyVisit } } }'

// Site cart ids -> Shopify product, variant, title and SKU (the live products, on previews too).
const PRODUCTS = {
  'pill-pod':       ['10454927868129', '51750564724961', 'Small Pill Pod', 'SMALL-PILL-POD'],
  'hybrid-pod':     ['10454921150689', '51750542541025', 'Large Pill Pod', 'LARGE-PILL-POD'],
  'powder-pod':     ['10454912467169', '51750522618081', 'Powder Pod', 'POWDER-POD'],
  'travel-scooper': ['10454938910945', '51750588547297', 'Travel Scooper', 'TRAVEL-SCOOPER'],
  'single-lid':     ['10454944743649', '51750601097441', 'Single Lid', 'SINGLE-LID'],
  // Viewed only: the cart holds the Full Stack as its three pods.
  'classic-stack':  ['10455100621025', '51750876315873', 'Full Stack', ''],
}
const PAGE_PRODUCT = { 'small-pill-pod': 'pill-pod', 'large-pill-pod': 'hybrid-pod', 'powder-pod': 'powder-pod', 'full-stack': 'classic-stack' }
const page = location.pathname.replace(/\/$/, '').split('/').pop().replace(/\.html$/, '')
const viewed = PRODUCTS[PAGE_PRODUCT[page]]

let tokens = null   // { uniqueToken, visitToken } once Shopify has answered

async function fetchTrackingValues() {
  const res = await fetch('/api/unstable/graphql.json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Storefront-Access-Token': STOREFRONT_TOKEN, 'Shopify-Storefront-Consent-Management': '1' },
    body: JSON.stringify({ query: COOKIE_QUERY }),
    signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
  })
  if (!res.ok) throw new Error('cookie request ' + res.status)
  const cookies = (await res.json()).data.consentManagement.cookies
  const read = getTrackingValues()
  // The same two values are in the answer itself, for browsers that do not expose the response's timing headers.
  const uniqueToken = read.uniqueToken || cookies.shopifyUnique
  const visitToken = read.visitToken || cookies.shopifyVisit
  if (!uniqueToken || !visitToken) throw new Error('no visitor tokens')
  return { uniqueToken, visitToken }
}

// Resolves true once the cookies are set, false if that failed (then no events, and the cart goes direct).
const ready = HAS_USER_CONSENT
  ? fetchTrackingValues().then((t) => { tokens = t; return true }).catch((e) => { console.warn('Shopify analytics off:', e.message); return false })
  : Promise.resolve(false)

function send(eventName, extra, currency) {
  ready.then((ok) => {
    if (!ok) return
    const payload = {
      ...getClientBrowserParameters(),
      ...tokens,
      shopId: SHOP_ID,
      storefrontId: STOREFRONT_ID,
      shopifySalesChannel: 'headless',
      currency: currency || (window.PilrCurrency ? window.PilrCurrency.get() : 'USD'),
      acceptedLanguage: 'EN',
      hasUserConsent: HAS_USER_CONSENT,
      analyticsAllowed: HAS_USER_CONSENT,
      marketingAllowed: HAS_USER_CONSENT,
      saleOfDataAllowed: HAS_USER_CONSENT,
      ...extra,
    }
    return sendShopifyAnalytics({ eventName, payload }, EVENTS_DOMAIN)
  }).catch(() => {}) // the library logs its own errors; analytics never breaks the page
}

// lines: [{ id, quantity, price }] with site cart ids.
function productData(lines) {
  const known = lines.filter((l) => PRODUCTS[l.id])
  return {
    products: known.map((l) => {
      const [product, variant, name, sku] = PRODUCTS[l.id]
      return { productGid: `gid://shopify/Product/${product}`, variantGid: `gid://shopify/ProductVariant/${variant}`, name, variantName: 'Default Title', brand: 'pilr', category: '', sku, price: String(l.price), quantity: l.quantity }
    }),
    totalValue: Math.round(known.reduce((sum, l) => sum + l.price * l.quantity, 0) * 100) / 100,
  }
}

const pageInfo = viewed
  ? { pageType: 'product', resourceId: `gid://shopify/Product/${viewed[0]}` }
  : { pageType: page === '' || page === 'index' ? 'index' : page === 'cart' ? 'cart' : 'page' }

// Page view on every page. PAGE_VIEW_2 is the page view without a product view built in, so the product pages'
// PRODUCT_VIEW (which carries the price, once it is known) is not counted twice.
send(AnalyticsEventName.PAGE_VIEW_2, pageInfo)

function handle([type, lines, currency]) {
  const data = productData(lines)
  if (!data.products.length) return
  if (type === 'product_view') send(AnalyticsEventName.PRODUCT_VIEW, { ...pageInfo, ...data }, currency)
  // No Shopify cart exists until checkout, so there is no cart id to send.
  if (type === 'add_to_cart') send(AnalyticsEventName.ADD_TO_CART, { cartId: '', ...data }, currency)
}
const waiting = window.pilrShopifyQueue || []
window.pilrShopifyQueue = { push: (event) => { try { handle(event) } catch (_) {} } }
waiting.forEach((event) => window.pilrShopifyQueue.push(event))

if (HAS_USER_CONSENT) {
  window.PilrShopify = {
    ready,
    // Sent with the cart so checkout gets the same visitor, also when the cart goes to Shopify directly.
    headers: () => (tokens ? { 'X-Shopify-UniqueToken': tokens.uniqueToken, 'X-Shopify-VisitToken': tokens.visitToken } : {}),
  }
}
