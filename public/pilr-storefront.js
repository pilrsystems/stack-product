// Native Shopify checkout: turns the site cart into a Storefront API cart and returns its checkoutUrl.
// Shopify prices it with its own automatic discounts and codes; nothing here sets a price.
;(function (global) {
  var DOMAIN = 'pilr-2.myshopify.com'
  var TOKEN = '9396df79576b2d44b767b40cdd0ebe8d'   // public Storefront token of the "Pilr Headless" channel
  var PATH = '/api/2025-10/graphql.json'
  var API = 'https://' + DOMAIN + PATH   // direct to Shopify
  var COOKIE_WAIT = 1000    // longest wait for the visitor cookies requested when the page loaded
  var BACKUP_AFTER = 1500   // if our proxy has not answered by now, also ask Shopify directly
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

  // One request to one address. Rejects unless Shopify's answer to cartCreate comes back.
  function post(url, body, fetcher, extra) {
    var abort = typeof AbortController === 'function' ? new AbortController() : null
    var timer = abort && setTimeout(function () { abort.abort() }, TIMEOUT)
    var headers = Object.assign({ 'Content-Type': 'application/json', 'X-Shopify-Storefront-Access-Token': TOKEN }, extra)
    var answer = Promise.resolve()
      .then(function () { return fetcher(url, { method: 'POST', headers: headers, body: body, signal: abort ? abort.signal : undefined }) })
      .then(function (res) { return res.json() })
      .finally(function () { if (timer) clearTimeout(timer) })
    return { answer: answer, cancel: function () { if (abort) abort.abort() } }
  }
  var usable = function (data) { return !!(data && data.data && data.data.cartCreate) }

  var proxyFailed = false   // for the rest of this page, go straight to Shopify

  // Through our own proxy, so the cart belongs to the same visitor as the analytics (Shopify then puts the visitor
  // tokens on the checkout address). The proxy is never required: if it fails, or is slow, Shopify is asked directly.
  // Without window.PilrShopify (analytics off or not loaded) this is the direct request, as before.
  async function send(body, fetcher) {
    var shop = global.PilrShopify
    if (!shop || proxyFailed) return post(API, body, fetcher, shop && shop.headers()).answer
    var cookiesOk = await Promise.race([shop.ready, new Promise(function (r) { setTimeout(r, COOKIE_WAIT, null) })])
    if (cookiesOk === false) return post(API, body, fetcher).answer
    return new Promise(function (resolve, reject) {
      var done = false, backup = null
      var proxy = post(PATH, body, fetcher, shop.headers())
      var timer = setTimeout(startBackup, BACKUP_AFTER)
      function finish(data, loser) { if (done) return; done = true; clearTimeout(timer); if (loser) loser.cancel(); resolve(data) }
      function startBackup() {
        if (done || backup) return
        clearTimeout(timer)
        backup = post(API, body, fetcher, shop.headers())
        backup.answer.then(function (data) {
          if (usable(data)) { if (!done) proxyFailed = true; return finish(data, proxy) }   // the proxy lost a 1.5 s head start
          // Shopify answered without a cart: report that answer unless the proxy still does better.
          proxy.answer.then(function (p) { finish(usable(p) ? p : data) }, function () { finish(data) })
        }, function (err) {
          proxy.answer.then(function (p) { if (usable(p)) finish(p); else if (!done) { done = true; reject(err) } }, function () { if (!done) { done = true; reject(err) } })
        })
      }
      proxy.answer.then(function (data) {
        if (usable(data)) return finish(data, backup)
        proxyFailed = true; startBackup()
      }, function () { if (!done) { proxyFailed = true; startBackup() } })
    })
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
