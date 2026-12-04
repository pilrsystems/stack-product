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
  // Only branch previews and localhost are "test". Every other address sells the real products.
  function isTestHost(host) { return /\.stack-product-dpu\.pages\.dev$/.test(host) || host === 'localhost' || host === '127.0.0.1' }
  function variantsFor(host) { return isTestHost(host) ? TEST_VARIANTS : LIVE_VARIANTS }

  // items: the site cart [{ id, quantity }]. Pod lines first. ONE pod line carries the free-gift note for the whole
  // order. Shopify lists lines newest first, so the last pod line sent is the first one shown.
  // A paid add-on (travel-scooper, single-lid, or a later "+$11 scooper" checkbox) is just another item.
  function buildInput(opts) {
    var P = global.PilrPricing
    var variants = opts.variants
    var qty = {}
    opts.items.forEach(function (i) { if (variants[i.id] && i.quantity > 0) qty[i.id] = (qty[i.id] || 0) + i.quantity })
    var note = P.includesText(P.gifts(qty))
    var noteOn = P.POD_IDS.filter(function (id) { return variants[id] && qty[id] }).pop()
    var lines = Object.keys(variants).filter(function (id) { return qty[id] }).map(function (id) {
      var line = { merchandiseId: 'gid://shopify/ProductVariant/' + variants[id], quantity: qty[id] }
      if (note && id === noteOn) line.attributes = [{ key: 'Order includes', value: note }]
      return line
    })
    return {
      lines: lines,
      discountCodes: opts.code ? [opts.code] : [],
      attributes: [{ key: 'preorder', value: 'yes' }].concat(opts.attributes || []),
      note: 'Pre-order placed on the pilr site',
      buyerIdentity: opts.country ? { countryCode: opts.country } : undefined,
    }
  }

  var MUTATION = 'mutation Create($input: CartInput!) { cartCreate(input: $input) { cart { checkoutUrl discountCodes { code applicable } ' +
    'discountAllocations { discountedAmount { amount } } ' +
    'lines(first: 20) { nodes { quantity attributes { key value } merchandise { ... on ProductVariant { id } } cost { subtotalAmount { amount currencyCode } totalAmount { amount } } discountAllocations { discountedAmount { amount } } } } ' +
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
  async function send(body, fetcher) {
    var shop = global.PilrShopify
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
    var data = await send(JSON.stringify({ query: MUTATION, variables: { input: input } }), fetcher || fetch)
    var made = data && data.data && data.data.cartCreate
    if (!made || !made.cart || (made.userErrors && made.userErrors.length)) throw new Error('cart failed: ' + JSON.stringify((data && data.errors) || (made && made.userErrors) || {}).slice(0, 300))
    return { cart: made.cart, input: input }
  }

  // What Shopify's cart costs next to what the site's own rules give at Shopify's unit prices (before tax and shipping).
  function compare(cart, input, variants, promoPercent) {
    var P = global.PilrPricing
    var idOf = {}
    Object.keys(variants).forEach(function (id) { idOf['gid://shopify/ProductVariant/' + variants[id]] = id })
    var qty = {}, unit = {}, shopify = 0, others = 0, currency = 'USD', got = 0
    cart.lines.nodes.forEach(function (l) {
      var id = idOf[l.merchandise.id]
      currency = l.cost.subtotalAmount.currencyCode
      got += l.quantity
      shopify += Number(l.cost.totalAmount.amount)
      if (P.POD_IDS.indexOf(id) !== -1) { qty[id] = (qty[id] || 0) + l.quantity; unit[id] = Number(l.cost.subtotalAmount.amount) / l.quantity }
      else others += Number(l.cost.subtotalAmount.amount)
    })
    cart.discountAllocations.forEach(function (a) { shopify -= Number(a.discountedAmount.amount) })
    var prices = {}
    P.POD_IDS.forEach(function (id) { prices[id] = unit[id] || 0 })
    var subtotal = P.pods(qty, prices, currency).total + others
    var expected = subtotal - (promoPercent ? P.codeDiscount(subtotal, promoPercent, currency) : 0)
    var wanted = input.lines.reduce(function (n, l) { return n + l.quantity }, 0)
    var round = function (n) { return Math.round(n * 100) / 100 }
    return { currency: currency, shopify: round(shopify), expected: round(expected), complete: got === wanted }
  }

  global.PilrStorefront = { isTestHost: isTestHost, variantsFor: variantsFor, buildInput: buildInput, createCart: createCart, compare: compare }
})(typeof window !== 'undefined' ? window : globalThis)
