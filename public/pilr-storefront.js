// Native Shopify checkout: turns the site cart into a Storefront API cart and returns its checkoutUrl.
// Shopify prices it with its own automatic discounts and codes; nothing here sets a price.
;(function (global) {
  var DOMAIN = 'pilr-2.myshopify.com'
  var TOKEN = '9396df79576b2d44b767b40cdd0ebe8d'   // public Storefront token of the "Pilr Headless" channel
  var API = 'https://' + DOMAIN + '/api/2025-10/graphql.json'
  var COOKIE_WAIT = 1000    // longest wait for the visitor tokens requested when the page loaded
  var RETRY_AFTER = 1200    // pause before the second try
  var TIMEOUT = 10000       // per request

  var LIVE_VARIANTS = { 'pill-pod': '51750564724961', 'hybrid-pod': '51750542541025', 'powder-pod': '51750522618081', 'travel-scooper': '51750588547297', 'single-lid': '51750601097441' }
  // Preview and local copies sell the hidden TEST pods (the paid scooper and lid have no test copy).
  var TEST_VARIANTS = { 'pill-pod': '51849159311585', 'hybrid-pod': '51849159344353', 'powder-pod': '51849159377121', 'travel-scooper': '51750588547297', 'single-lid': '51750601097441' }
  // The free lid and scooper are real order lines: hidden one-item Shopify bundles around the real Single Lid and
  // Travel Scooper (so Shopify takes them from the real stock), taken to $0 by the automatic discount
  // "Free gift with pre-order". Published to this channel only.
  var GIFT_VARIANTS = { lid: '51948626641121', scooper: '51948626673889' }
  // Only branch previews and localhost are "test". Every other address sells the real products.
  function isTestHost(host) { return /\.stack-product-dpu\.pages\.dev$/.test(host) || host === 'localhost' || host === '127.0.0.1' }
  function variantsFor(host) { return isTestHost(host) ? TEST_VARIANTS : LIVE_VARIANTS }

  // items: the site cart [{ id, quantity }]. Shopify lists lines newest first, so the gifts are sent first to be shown
  // last. A paid add-on (travel-scooper, single-lid) is just another item, separate from the free one.
  function buildInput(opts) {
    var P = global.PilrPricing
    var variants = opts.variants
    var qty = {}
    opts.items.forEach(function (i) { if (variants[i.id] && i.quantity > 0) qty[i.id] = (qty[i.id] || 0) + i.quantity })
    var line = function (variant, quantity) { return { merchandiseId: 'gid://shopify/ProductVariant/' + variant, quantity: quantity } }
    var earned = P.gifts(qty)
    var gifts = ['scooper', 'lid'].filter(function (k) { return earned[k] > 0 }).map(function (k) { return line(GIFT_VARIANTS[k], earned[k]) })
    var lines = gifts.concat(Object.keys(variants).filter(function (id) { return qty[id] }).map(function (id) { return line(variants[id], qty[id]) }))
    // pilr_gifts tells the gift webhook that this order carries its gifts as lines, so it must not move their stock.
    var own = [{ key: 'preorder', value: 'yes' }].concat(gifts.length ? [{ key: 'pilr_gifts', value: 'lines' }] : [])
    return {
      lines: lines,
      discountCodes: opts.code ? [opts.code] : [],
      attributes: own.concat(opts.attributes || []),
      note: opts.note || 'Pre-order placed on the pilr site',   // the order source label when the site gives one (public/pilr-source.js)
      buyerIdentity: opts.country ? { countryCode: opts.country } : undefined,
    }
  }

  var MUTATION = 'mutation Create($input: CartInput!) { cartCreate(input: $input) { cart { checkoutUrl discountCodes { code applicable } ' +
    'discountAllocations { discountedAmount { amount } } ' +
    'lines(first: 20) { nodes { quantity merchandise { ... on ProductVariant { id } } cost { subtotalAmount { amount currencyCode } totalAmount { amount } } discountAllocations { discountedAmount { amount } } } } ' +
    'cost { totalAmount { amount currencyCode } } } userErrors { message } } }'

  // Cart requests go from the shopper's browser straight to Shopify, never through our own proxy: Shopify throttles
  // carts created from the proxy's shared address.
  async function post(body, fetcher, extra) {
    var abort = typeof AbortController === 'function' ? new AbortController() : null
    var timer = abort && setTimeout(function () { abort.abort() }, TIMEOUT)
    var headers = Object.assign({ 'Content-Type': 'application/json', 'X-Shopify-Storefront-Access-Token': TOKEN }, extra)
    try {
      var res = await fetcher(API, { method: 'POST', headers: headers, body: body, signal: abort ? abort.signal : undefined })
      return await res.json()
    } finally { if (timer) clearTimeout(timer) }
  }
  var usable = function (data) { return !!(data && data.data && data.data.cartCreate && data.data.cartCreate.cart) }
  var pause = function (ms) { return new Promise(function (r) { setTimeout(r, ms) }) }

  // One retry when Shopify gives no cart (throttled, network). The visitor tokens keep the cart with the same visitor
  // as the analytics; without window.PilrShopify (analytics off or not loaded) the request goes without them.
  // A question that is not a purchase (anonymous) never carries them, so Shopify does not count it as the visitor's cart.
  async function send(body, fetcher, anonymous) {
    var shop = anonymous ? null : global.PilrShopify
    if (shop) await Promise.race([shop.ready, pause(COOKIE_WAIT)])
    var extra = shop && shop.headers()
    try {
      var first = await post(body, fetcher, extra)
      if (usable(first)) return first
    } catch (_) {}
    await pause(RETRY_AFTER)
    return post(body, fetcher, extra)
  }

  async function createCart(opts, fetcher) {
    var input = buildInput(opts)
    if (!input.lines.length) throw new Error('nothing to buy')
    var data = await send(JSON.stringify({ query: MUTATION, variables: { input: input } }), fetcher || fetch, opts.anonymous)
    var made = data && data.data && data.data.cartCreate
    if (!made || !made.cart || (made.userErrors && made.userErrors.length)) throw new Error('cart failed: ' + JSON.stringify((data && data.errors) || (made && made.userErrors) || {}).slice(0, 300))
    return { cart: made.cart, input: input }
  }

  // What Shopify's cart costs next to what the site's own rules give at Shopify's unit prices (before tax and shipping).
  function compare(cart, input, variants, promoPercent) {
    var P = global.PilrPricing
    var idOf = {}
    Object.keys(variants).forEach(function (id) { idOf['gid://shopify/ProductVariant/' + variants[id]] = id })
    var giftIds = Object.keys(GIFT_VARIANTS).map(function (k) { return 'gid://shopify/ProductVariant/' + GIFT_VARIANTS[k] })
    var qty = {}, unit = {}, shopify = 0, others = 0, currency = 'USD', got = 0, giftsFree = true
    cart.lines.nodes.forEach(function (l) {
      var id = idOf[l.merchandise.id]
      currency = l.cost.subtotalAmount.currencyCode
      got += l.quantity
      shopify += Number(l.cost.totalAmount.amount)
      if (giftIds.indexOf(l.merchandise.id) !== -1) { if (Number(l.cost.totalAmount.amount) > 0) giftsFree = false }
      else if (P.POD_IDS.indexOf(id) !== -1) { qty[id] = (qty[id] || 0) + l.quantity; unit[id] = Number(l.cost.subtotalAmount.amount) / l.quantity }
      else others += Number(l.cost.subtotalAmount.amount)
    })
    cart.discountAllocations.forEach(function (a) { shopify -= Number(a.discountedAmount.amount) })
    var prices = {}
    P.POD_IDS.forEach(function (id) { prices[id] = unit[id] || 0 })
    var subtotal = P.pods(qty, prices, currency).total + others
    var expected = subtotal - (promoPercent ? P.codeDiscount(subtotal, promoPercent, currency) : 0)
    // A code worth the whole cart takes the place of the gift discount: the gifts cost nothing then either.
    if (Math.round(shopify * 100) <= 0) giftsFree = true
    var wanted = input.lines.reduce(function (n, l) { return n + l.quantity }, 0)
    var round = function (n) { return Math.round(n * 100) / 100 }
    return { currency: currency, shopify: round(shopify), expected: round(expected), complete: got === wanted, giftsFree: giftsFree }
  }

  global.PilrStorefront = { isTestHost: isTestHost, variantsFor: variantsFor, GIFT_VARIANTS: GIFT_VARIANTS, buildInput: buildInput, createCart: createCart, compare: compare }
})(typeof window !== 'undefined' ? window : globalThis)
