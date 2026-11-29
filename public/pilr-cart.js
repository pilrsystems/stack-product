// ── pilr Cart ────────────────────────────────────────────────────────────────
// localStorage-based cart. When Shopify goes live, replace the storage layer
// (getCart / saveCart) with fetch calls to /cart.js and /cart/change.js.
// The public API surface stays the same so all product-page code still works.

;(function(global) {
  const STORAGE_KEY = 'pilr_cart'

  // Prices, tiers, free gifts and rounding all come from pilr-pricing.js.
  // The cart stores only things the shopper buys. The free lid and scooper are worked out from the pods and only
  // displayed (they are not Shopify products); checkout receives them as a note on the pod lines.
  // The Full Stack is not a cart item: adding it adds one of each pod, which the 3-pod tier prices at $68.
  const P_ = global.PilrPricing
  const POD_PRODUCT = {
    'pill-pod':   { title: 'Small Pill Pod', image: 'images/lifestyle_section/Pill Pod Hero.png' },
    'hybrid-pod': { title: 'Large Pill Pod', image: 'images/lifestyle_section/Hybrid Pod.png' },
    'powder-pod': { title: 'Powder Pod', image: 'images/lifestyle_section/Powder Pod Render.png' },
  }
  const GIFT_PRODUCT = {
    lid:     { id: 'single-lid-free', title: 'Free Single Lid', image: 'images/lifestyle_section/Single Lid Card.webp' },
    scooper: { id: 'travel-scooper-free', title: 'Free Travel Scooper', image: 'images/lifestyle_section/Scooper.png' },
  }
  const FREE_SHIPPING_THRESHOLD = 75

  // [{ product, quantity }] with every Full Stack written out as its three pods, one entry per id.
  function expandList(list) {
    const out = []
    const push = (product, quantity) => {
      const found = out.find(w => w.product.id === product.id)
      if (found) found.quantity += quantity
      else out.push({ product, quantity })
    }
    list.forEach(w => {
      if (w.product.id === 'classic-stack') P_.POD_IDS.forEach(id => push({ id, ...POD_PRODUCT[id], price: P_.USD[id] }, w.quantity))
      else push(w.product, w.quantity)
    })
    return out
  }

  // A cart saved by the earlier version: Full Stacks become pods, free-gift lines go away, and any units
  // bought beyond the free allowance stay as paid scoopers / lids.
  function migrateCart() {
    const cart = getCart()
    if (!cart.items.some(i => /^(classic-stack|travel-scooper-free|single-lid-free)$/.test(i.id))) return
    const count = id => cart.items.filter(i => i.id === id).reduce((n, i) => n + i.quantity, 0)
    const stacks = count('classic-stack')
    const singles = P_.POD_IDS.reduce((n, id) => n + count(id), 0)
    const paid = {
      'travel-scooper': Math.max(0, count('travel-scooper-free') - 1),
      'single-lid': Math.max(0, count('single-lid-free') - Math.max(1, stacks + Math.ceil(singles / 3))),
    }
    const items = []
    const push = item => {
      const found = items.find(i => i.id === item.id)
      if (found) found.quantity += item.quantity
      else items.push({ ...item })
    }
    cart.items.forEach(i => {
      if (i.id === 'classic-stack') expandList([{ product: i, quantity: i.quantity }]).forEach(w => push({ ...w.product, quantity: w.quantity }))
      else if (!/-free$/.test(i.id)) push(i)
    })
    if (paid['travel-scooper']) push({ id: 'travel-scooper', title: 'Travel Scooper', price: P_.USD.scooper, image: GIFT_PRODUCT.scooper.image, quantity: paid['travel-scooper'] })
    if (paid['single-lid']) push({ id: 'single-lid', title: 'Single Lid', price: P_.USD.lid, image: GIFT_PRODUCT.lid.image, quantity: paid['single-lid'] })
    const next = repriceStackingPods({ items })
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }

  // ── Local currency ──────────────────────────────────────────────────────────
  // The cart does all its maths in whatever currency the shopper chose, from Shopify's own local prices.
  const FLAT_PRICE_KEY = { 'travel-scooper': 'scooper', 'single-lid': 'lid' }
  const currencyCode = () => (global.PilrCurrency ? global.PilrCurrency.get() : 'USD')
  const priceOf = key => (global.PilrCurrency ? global.PilrCurrency.price(key) : P_.USD[key])
  const money2 = n => Math.round(n * 100) / 100
  function podQty(items) {
    const qty = {}
    items.forEach(i => { if (P_.POD_IDS.includes(i.id)) qty[i.id] = (qty[i.id] || 0) + i.quantity })
    return qty
  }
  function podPricing(qty) {
    const prices = {}
    P_.POD_IDS.forEach(id => { prices[id] = priceOf(id) })
    return P_.pods(qty, prices, currencyCode())
  }
  // Sets price/listPrice on every line from the cart as a whole (the tier depends on the combined pod count).
  function repriceStackingPods(cart) {
    const priced = podPricing(podQty(cart.items))
    cart.items.forEach(i => {
      if (FLAT_PRICE_KEY[i.id]) { i.price = priceOf(FLAT_PRICE_KEY[i.id]); delete i.listPrice }
      else if (priced.lines[i.id]) { i.price = priced.lines[i.id].unit; i.listPrice = priced.lines[i.id].list }
    })
    return cart
  }
  // The free lines to show: [{ id, title, image, quantity, listTotal }]
  function getGifts(items) {
    const earned = P_.gifts(podQty(items || getCart().items))
    return ['lid', 'scooper'].filter(k => earned[k] > 0).map(k => ({ ...GIFT_PRODUCT[k], quantity: earned[k], listTotal: money2(priceOf(k) * earned[k]) }))
  }

  function getCart() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY)) || { items: [] }
    } catch (_) {
      return { items: [] }
    }
  }

  function saveCart(cart) {
    // Emptying the cart takes the promo code off, so it has to be unlocked again.
    if (!cart.items.length) dropPromo()
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cart))
    global.dispatchEvent(new CustomEvent('pilr:cart-updated', { detail: cart }))
  }


  // Sends the cart to /api/checkout (netlify/functions/create-checkout.mjs), which
  // builds a Shopify draft order with the site's own prices and returns Shopify's
  // payment page. While that function is switched off (it answers 503) the
  // original "available soon" message is shown instead.
  const CHECKOUT_SOON_MESSAGE = 'Checkout will be available once our store is live. Thank you for your interest!'
  // Coming back from Shopify's checkout with the browser's Back button restores this page exactly as it
  // was left, including a checkout button stuck on "One moment…". Put those buttons back to normal.
  function resetCheckoutButtons() {
    document.querySelectorAll('[data-checkout-label]').forEach(function (b) {
      b.disabled = false
      b.textContent = b.dataset.checkoutLabel
    })
  }
  global.addEventListener('pageshow', resetCheckoutButtons)

  // ── GA4 ───────────────────────────────────────────────────────────────────
  // The site sends view_item, add_to_cart and view_cart (the gtag tag is on every page). Shopify's Google & YouTube
  // app sends begin_checkout and purchase from checkout, to the same property, so the site must never send purchase.
  // One exception: the app sends no begin_checkout on the draft-order (fallback) checkout, so the site sends it
  // there, and only there.
  // item_id is built exactly as that app builds it: shopify_<target country>_<product id>_<variant id>.
  // 'ZZ' is the target_country in the app's pixel settings (see webPixelsConfigList on checkout.pilrsystems.com);
  // if the app's Merchant Center country changes, change it here too. item_name is the Shopify product title.
  // The live product ids are used on previews as well.
  const GA_COUNTRY = 'ZZ'
  const GA_PRODUCT = {
    'pill-pod':       ['10454927868129', '51750564724961', 'Small Pill Pod'],
    'hybrid-pod':     ['10454921150689', '51750542541025', 'Large Pill Pod'],
    'powder-pod':     ['10454912467169', '51750522618081', 'Powder Pod'],
    'travel-scooper': ['10454938910945', '51750588547297', 'Travel Scooper'],
    'single-lid':     ['10454944743649', '51750601097441', 'Single Lid'],
    // Viewed only: the cart and checkout hold the Full Stack as its three pods.
    'classic-stack':  ['10455100621025', '51750876315873', 'Full Stack'],
  }
  // Meta pixel AddToCart (pilr-meta.js). Never lets the pixel break the cart.
  function metaAdded(list) {
    try { if (global.pilrMeta) global.pilrMeta.cartAdded(list) } catch (_) {}
  }
  // Shopify analytics (src/shopify-analytics.js reads this queue; it may load after this script).
  function shopifyEvent(type, lines) {
    try { (global.pilrShopifyQueue = global.pilrShopifyQueue || []).push([type, lines, currencyCode()]) } catch (_) {}
  }
  // list: [{ product: { id }, quantity }], priced like the GA4 add_to_cart.
  function shopifyAdded(cart, list) {
    shopifyEvent('add_to_cart', list.map(w => {
      const item = cart.items.find(i => i.id === w.product.id)
      return item && { id: item.id, price: item.price, quantity: w.quantity }
    }).filter(Boolean))
  }
  // Never lets analytics break the cart.
  function track(name, lines, currency, total) {
    try {
      if (typeof global.gtag !== 'function') return
      const items = lines.filter(l => GA_PRODUCT[l.id]).map(l => {
        const [product, variant, title] = GA_PRODUCT[l.id]
        return { item_id: ['shopify', GA_COUNTRY, product, variant].join('_'), item_name: title, price: l.price, quantity: l.quantity }
      })
      if (!items.length) return
      const value = total != null ? total : money2(items.reduce((sum, i) => sum + i.price * i.quantity, 0))
      global.gtag('event', name, { currency: currency || currencyCode(), value, items })
    } catch (_) {}
  }
  // added: { id: quantity }. Prices are what the cart now shows for one unit (the pod tier discount included).
  function trackAdded(cart, added) {
    track('add_to_cart', cart.items.filter(i => added[i.id]).map(i => ({ id: i.id, price: i.price, quantity: added[i.id] })))
  }
  const trackViewCart = () => track('view_cart', getCart().items)
  // Draft-order checkout only. value is after the promo code, like the app's begin_checkout. GA sends it as the page
  // closes for the redirect.
  const trackDraftCheckout = () => track('begin_checkout', getCart().items, null, money2(getCartTotal() - getPromoDiscount()))

  // Clarity events, sent only when there is a checkout to redirect to. Clarity queues the calls and nothing is
  // awaited, so a missing, blocked or broken Clarity never holds up the redirect.
  function trackClarityCheckout(draftOrderId) {
    try {
      if (typeof global.clarity !== 'function') return
      global.clarity('event', 'begin_checkout')
      if (draftOrderId) global.clarity('set', 'draft_order_id', String(draftOrderId))
    } catch (_) {}
  }

  async function getCheckoutConfig() {
    try {
      const res = await fetch('/api/checkout-config', { cache: 'no-store' })
      const data = res.ok ? await res.json() : null
      if (data && (data.mode === 'storefront' || data.mode === 'draft')) return data
    } catch (_) {}
    return { mode: 'draft', attributes: [] }
  }

  // Shopify's own cart and checkout. Returns true when it has handled the click. Anything wrong (Shopify down, a
  // tier discount not active, a line missing) returns false, and the draft-order checkout takes over at the same prices.
  async function nativeCheckout(config, reset) {
    try {
      const S = global.PilrStorefront
      const variants = S.variantsFor(global.location.hostname)
      const promo = getPromo()
      const country = global.PilrCurrency ? global.PilrCurrency.country() : ''
      const made = await S.createCart({ items: getCart().items, variants, code: promo && promo.code, attributes: config.attributes, country: /^[A-Z]{2}$/.test(country) ? country : '' })
      const refused = promo && !made.cart.discountCodes.some(d => d.applicable && d.code.toUpperCase() === promo.code.toUpperCase())
      if (refused) { reset(); setPromo(null); alert('That promo code cannot be used on this cart. It has been removed.'); return true }
      const check = S.compare(made.cart, made.input, variants, promo && promo.percent)
      // Other codes have their own rules (some replace the pod discounts), so only the site's own pricing is compared.
      const comparable = !promo || isHouseCode(promo.code)
      if (!check.complete || (comparable && check.shopify > check.expected + 0.001)) { console.warn('native checkout skipped', check); return false }
      trackClarityCheckout()
      global.location.href = made.cart.checkoutUrl
      return true
    } catch (err) {
      console.warn('native checkout failed', err && err.message)
      return false
    }
  }

  async function startCheckout(btn) {
    const label = btn ? (btn.dataset.checkoutLabel || btn.textContent) : ''
    if (btn) { btn.dataset.checkoutLabel = label; btn.disabled = true; btn.textContent = 'One moment…' }
    const reset = () => { if (btn) { btn.disabled = false; btn.textContent = label } }
    const config = await getCheckoutConfig()
    if (config.mode === 'storefront') {
      if (await nativeCheckout(config, reset)) return
      // The draft-order checkout only knows FIRST1000: never send someone there without the code they applied.
      const p = getPromo()
      if (p && !isHouseCode(p.code)) { reset(); alert('We could not open checkout with your code. Please try again in a moment.'); return }
    }
    try {
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: getCart().items.map(i => ({ id: i.id, quantity: i.quantity })), code: (getPromo() || {}).code, currency: global.PilrCurrency ? global.PilrCurrency.get() : 'USD', country: global.PilrCurrency ? global.PilrCurrency.country() : '' }),
      })
      if (res.status === 400) {
        const bad = await res.json().catch(() => null)
        if (bad && bad.error === 'promo invalid') { reset(); setPromo(null); alert((bad.message || 'That promo code can no longer be used.') + ' It has been removed from your cart.'); return }
      }
      if (res.status === 503 || res.status === 404) { reset(); alert(CHECKOUT_SOON_MESSAGE); return }
      const data = await res.json()
      if (res.ok && data && data.url) {
        trackDraftCheckout()
        trackClarityCheckout(data.draftOrderId)
        global.location.href = data.url
        return
      }
      throw new Error('no url')
    } catch (_) {
      reset()
      alert('Sorry, checkout did not load. Please try again in a moment.')
    }
  }

  // Add or increment a product. `product` shape:
  //   { id, title, price, image, variantId? }
  // variantId is unused locally but will be needed for Shopify.
  function addToCart(product, quantity) {
    return addMany([{ product, quantity }])
  }
  // Several products from one click ([{ product, quantity }]): one GA4 add_to_cart for all of them.
  function addMany(list) {
    const wanted = list.map(w => ({ product: w.product, quantity: w.quantity || 1 }))
    const cart = getCart()
    const added = {}
    if (!wanted.length) return cart
    expandList(wanted).forEach(w => {
      const existing = cart.items.find(i => i.id === w.product.id)
      if (existing) existing.quantity += w.quantity
      else cart.items.push({ ...w.product, quantity: w.quantity })
      added[w.product.id] = w.quantity
    })
    repriceStackingPods(cart)
    saveCart(cart)
    trackAdded(cart, added)
    metaAdded(expandList(wanted))
    shopifyAdded(cart, expandList(wanted))
    wanted.forEach(() => {
      try { global.clarity && global.clarity('event', 'add_to_cart') } catch (_) {}
    })
    return cart
  }

  function updateQuantity(id, quantity) {
    const cart = getCart()
    let more = 0   // units added with the cart's "+" button
    if (quantity <= 0) {
      cart.items = cart.items.filter(i => i.id !== id)
    } else {
      const item = cart.items.find(i => i.id === id)
      if (item) { more = quantity - item.quantity; item.quantity = quantity }
    }
    repriceStackingPods(cart)
    saveCart(cart)
    if (more > 0) trackAdded(cart, { [id]: more })
    if (more > 0) metaAdded([{ product: { id }, quantity: more }])
    if (more > 0) shopifyAdded(cart, [{ product: { id }, quantity: more }])
    return cart
  }

  function removeFromCart(id) {
    return updateQuantity(id, 0)
  }

  // The number on the cart icon (and in the drawer title) counts what the customer chose to add, not the free gifts.
  function getCartCount() {
    return getCart().items.reduce((sum, i) => sum + i.quantity, 0)
  }

  function getCartTotal() {
    return money2(getCart().items.reduce((sum, i) => sum + i.price * i.quantity, 0))
  }

  // Promo code applied in the cart. With Shopify's checkout, ANY Shopify discount code works: the cart is sent to
  // Shopify with the code, and Shopify's answer (does it apply, and what does the cart then cost) is what we show.
  // Shopify applies the code again at checkout. In the draft-order (rollback) mode only FIRST1000 works, checked by
  // /api/promo as before. The code is kept in the browser so it survives page changes: { code, shopify?, percent? }
  const PROMO_KEY = 'pilr-promo'
  const HOUSE_CODE = 'FIRST1000'   // the site's own offer: its percentage is known, so it can be shown at once
  const HOUSE_PERCENT = 20
  const isHouseCode = code => String(code || '').toUpperCase() === HOUSE_CODE
  function getPromo() {
    try { return JSON.parse(localStorage.getItem(PROMO_KEY)) || null } catch (_) { return null }
  }
  function setPromo(p) {
    try { if (p) localStorage.setItem(PROMO_KEY, JSON.stringify(p)); else localStorage.removeItem(PROMO_KEY) } catch (_) {}
    if (!p) quote = null
    global.dispatchEvent(new CustomEvent('pilr:cart-updated', { detail: getCart() }))
  }

  let quote = null          // Shopify's last answer: { key, applicable, total, currency }
  let quoting = ''          // the key being asked about right now
  let quoteFailed = ''      // the key Shopify could not be asked about
  const countryCode = () => {
    const c = global.PilrCurrency ? global.PilrCurrency.country() : ''
    return /^[A-Z]{2}$/.test(c) ? c : ''
  }
  const quoteKey = (code, items) => JSON.stringify([code.toUpperCase(), countryCode(), currencyCode(), items.map(i => i.id + ':' + i.quantity).sort()])

  // A throwaway Shopify cart with these items and this code. Nothing is ordered and no code use is counted.
  async function askShopify(code, items) {
    const S = global.PilrStorefront
    const variants = S.variantsFor(global.location.hostname)
    const made = await S.createCart({ items, variants, code, country: countryCode() })
    const found = made.cart.discountCodes.find(d => d.code.toUpperCase() === code.toUpperCase())
    const check = S.compare(made.cart, made.input, variants)
    return { key: quoteKey(code, items), applicable: !!(found && found.applicable), total: check.shopify, currency: check.currency }
  }

  // Asks again whenever the cart, country or code has changed since Shopify's last answer.
  function refreshQuote() {
    const p = getPromo()
    const items = getCart().items
    if (!p || !p.shopify || !items.length) return
    const key = quoteKey(p.code, items)
    if ((quote && quote.key === key) || quoting === key || quoteFailed === key) return
    quoting = key
    askShopify(p.code, items).then(q => { if (quoting === key) { quote = q; quoteFailed = '' } })
      .catch(() => { if (quoting === key) quoteFailed = key })
      .then(() => {
        if (quoting !== key) return
        quoting = ''
        global.dispatchEvent(new CustomEvent('pilr:cart-updated', { detail: getCart() }))
      })
  }
  global.addEventListener('pilr:cart-updated', refreshQuote)
  global.addEventListener('DOMContentLoaded', refreshQuote)

  // 'applied' | 'checking' | 'not-applicable' | 'unknown' (Shopify could not be reached)
  function getPromoState() {
    const p = getPromo()
    if (!p) return null
    if (!p.shopify) return 'applied'
    const key = quoteKey(p.code, getCart().items)
    if (quote && quote.key === key) return quote.applicable ? 'applied' : 'not-applicable'
    return quoteFailed === key ? 'unknown' : 'checking'
  }
  // Amount the promo takes off what the site shows (0 when no code is applied).
  function getPromoDiscount() {
    const p = getPromo()
    if (!p) return 0
    const state = getPromoState()
    if (state === 'not-applicable') return 0
    if (p.shopify && state === 'applied' && quote.currency === currencyCode()) return Math.max(0, money2(getCartTotal() - quote.total))
    // FIRST1000 while Shopify is answering, and the draft-order mode: the known percentage.
    return p.percent ? P_.codeDiscount(getCartTotal(), p.percent, currencyCode()) : 0
  }
  let promoMessage = ''
  function dropPromo() {
    promoMessage = ''
    quote = null
    try { localStorage.removeItem(PROMO_KEY) } catch (_) {}
  }
  // extra: [{ product, quantity }] about to be added (a button that applies a code and adds pods in one click).
  async function applyPromoCode(code, extra) {
    code = String(code || '').trim()
    if (!code) { promoMessage = 'Enter a code.'; return }
    try {
      const config = await getCheckoutConfig()
      if (config.mode === 'storefront') {
        const items = getCart().items.map(i => ({ id: i.id, quantity: i.quantity }))
        expandList(extra || []).forEach(w => items.push({ id: w.product.id, quantity: w.quantity }))
        if (!items.length) { promoMessage = 'Add an item first, then apply your code.'; return }
        const answer = await askShopify(code, items)
        if (answer.applicable) {
          promoMessage = ''
          quote = answer
          quoteFailed = ''
          setPromo({ code: code.toUpperCase(), shopify: true, ...(isHouseCode(code) ? { percent: HOUSE_PERCENT } : {}) })
          return
        }
        promoMessage = 'That code is not valid for this cart.'
      } else {
        const res = await fetch('/api/promo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })
        const data = await res.json()
        if (res.ok && data && data.valid) { promoMessage = ''; setPromo({ code: data.code, percent: data.percent }); return }
        promoMessage = (data && data.message) || 'That code is not valid.'
      }
    } catch (_) {
      promoMessage = 'Could not check that code. Please try again.'
    }
    global.dispatchEvent(new CustomEvent('pilr:cart-updated', { detail: getCart() }))
  }

  function clearCart() {
    saveCart({ items: [] })
  }

  function formatMoney(dollars) {
    // Whole-dollar amounts show as "$24", not "$24.00" — same convention as
    // system-builder.js's own formatPrice. Rounded first so float noise
    // (e.g. 32 * 0.85 - style multiplication) doesn't spuriously trip the
    // decimal branch.
    const rounded = Math.round(dollars * 100) / 100
    const cur = global.PilrCurrency
    if (cur && cur.get() !== 'USD') return cur.fmt(rounded)
    return '$' + (Number.isInteger(rounded) ? rounded : rounded.toFixed(2))
  }

  // Maps a cart line's id to its own product page, so a UI can link an item
  // back to where it was bought. The two free-perk ids share their paid
  // counterpart's page.
  const PRODUCT_PAGE_BY_ID = {
    'pill-pod': 'small-pill-pod.html',
    'hybrid-pod': 'large-pill-pod.html',
    'powder-pod': 'powder-pod.html',
    'classic-stack': 'full-stack.html',
    'travel-scooper': 'travel-scooper.html',
    'travel-scooper-free': 'travel-scooper.html',
    'single-lid': 'single-lid.html',
    'single-lid-free': 'single-lid.html',
  }

  // Short one-line blurb shown under each cart drawer row, Hears-style
  // ("Great, your ears will thank you."). Free-perk ids share their paid
  // counterpart's line.
  const PRODUCT_BLURB_BY_ID = {
    'pill-pod': 'Keeps your pills organized.',
    'hybrid-pod': 'Fits medium and large capsules.',
    'powder-pod': 'Keeps your powder fresh.',
    'classic-stack': 'One of each pod. Built to travel with both pills and powder.',
    'travel-scooper': '5 mL stainless steel. Fits right inside your Powder Pod.',
    'travel-scooper-free': '5 mL stainless steel. Fits right inside your Powder Pod.',
    'single-lid': 'Caps your stack. Compatible with all three pods.',
    'single-lid-free': 'Caps your stack. Compatible with all three pods.',
  }

  // The descriptions shown on the Shop all page, used for the rows in "Your Items".
  // Also used for the Free Gifts rows.
  const CATALOG_BLURB_BY_ID = {
    'pill-pod': 'Built for your smaller pills and tablets.',
    'hybrid-pod': 'Built for your larger pills, capsules, and gummies.',
    'powder-pod': 'Built for any powder.',
    'classic-stack': 'One of each pod. Built to travel with both pills and powder.',
    'travel-scooper': '5 mL stainless steel. Fits right inside your Powder Pod.',
    'travel-scooper-free': '5 mL stainless steel. Fits right inside your Powder Pod.',
    'single-lid': 'Caps your stack. Compatible with all three pods.',
    'single-lid-free': 'Caps your stack. Compatible with all three pods.',
  }

  // Single source of truth for how a cart line's price should be shown,
  // used by both cart.html's full-page list and the nav cart drawer so the
  // two views can never drift from each other.
  function getItemDisplay(item) {
    const lineTotal = money2(item.price * item.quantity)
    const lineListTotal = item.listPrice != null ? money2(item.listPrice * item.quantity) : null
    return {
      href: PRODUCT_PAGE_BY_ID[item.id] || null,
      lineTotal,
      lineListTotal,
      hasDiscount: lineListTotal != null && lineListTotal > lineTotal,
    }
  }

  // ── Nav badge ─────────────────────────────────────────────────────────────
  // Injects a count bubble on every cart icon found in the page.
  function updateNavBadge() {
    const count = getCartCount()
    document.querySelectorAll('.nav-cart-badge').forEach(el => el.remove())
    if (count === 0) return
    document.querySelectorAll('.nav-cart-btn, .nav-cart-icon').forEach(el => {
      const badge = document.createElement('span')
      badge.className = 'nav-cart-badge'
      badge.textContent = count > 9 ? '9+' : count
      el.style.position = 'relative'
      el.appendChild(badge)
    })
  }

  global.addEventListener('pilr:cart-updated', updateNavBadge)
  document.addEventListener('DOMContentLoaded', updateNavBadge)

  // ── Cart drawer ───────────────────────────────────────────────────────────
  // A slide-in panel that opens from the nav cart icon on every page instead
  // of navigating to cart.html. cart.html still exists as a full-page
  // fallback (direct links/bookmarks), so its own cart icon is left to
  // behave normally rather than popping a redundant drawer over a page
  // that's already showing the same thing.
  const DRAWER_ID = 'pilr-cart-drawer'

  function buildDrawer() {
    if (document.getElementById(DRAWER_ID)) return

    const overlay = document.createElement('div')
    overlay.className = 'cart-drawer-overlay'
    overlay.id = 'cart-drawer-overlay'

    const drawer = document.createElement('aside')
    drawer.className = 'cart-drawer'
    drawer.id = DRAWER_ID
    drawer.setAttribute('aria-hidden', 'true')
    drawer.innerHTML =
      '<div class="cart-drawer-header">' +
        '<h2>Cart<span class="cart-drawer-count" id="cart-drawer-count"></span></h2>' +
        '<button type="button" class="cart-drawer-close" aria-label="Close cart">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
        '</button>' +
      '</div>' +
      '<div class="cart-drawer-shipping" id="cart-drawer-shipping"></div>' +
      '<div class="cart-drawer-body" id="cart-drawer-body"></div>' +
      '<div class="cart-drawer-footer" id="cart-drawer-footer"></div>'

    document.body.appendChild(overlay)
    document.body.appendChild(drawer)

    overlay.addEventListener('click', closeDrawer)
    drawer.querySelector('.cart-drawer-close').addEventListener('click', closeDrawer)

    // Delegated so newly-rendered rows (every renderDrawer() call replaces
    // the body's innerHTML) stay wired without re-attaching listeners.
    // Removal is qty -> 0 via the "-" button.
    drawer.querySelector('#cart-drawer-body').addEventListener('click', e => {
      const qtyBtn = e.target.closest('.cart-drawer-qty-btn')
      const offerAddBtn = e.target.closest('.cart-drawer-offer-add')
      const offerArrow = e.target.closest('.cart-drawer-offers-arrow')
      if (qtyBtn && qtyBtn.dataset.extra) {
        stepExtra(qtyBtn.dataset.key, Number(qtyBtn.dataset.extra))
        renderDrawer()
      } else if (qtyBtn) {
        const key = qtyBtn.dataset.key
        const current = getCart().items.find(i => i.id === key)
        const qty = current ? current.quantity : 0
        updateQuantity(key, qtyBtn.dataset.action === 'increase' ? qty + 1 : Math.max(0, qty - 1))
        renderDrawer()
      } else if (offerAddBtn) {
        const id = offerAddBtn.dataset.offerId
        const offer = OFFER_PRODUCTS.find(p => p.id === id)
        if (offer) {
          // List price only — addToCart reprices it against the cart's new combined pod count.
          addToCart({ id: offer.id, title: offer.title, price: priceOf(id), image: offer.image }, 1)
          renderDrawer()
        }
      } else if (offerArrow) {
        const track = drawer.querySelector('#cart-drawer-offers-track')
        if (track) track.scrollBy({ left: offerArrow.dataset.dir === '-1' ? -track.clientWidth : track.clientWidth, behavior: 'smooth' })
      }
    })
  }

  function isDrawerOpen() {
    const drawer = document.getElementById(DRAWER_ID)
    return !!drawer && drawer.classList.contains('open')
  }

  function openDrawer() {
    const wasOpen = isDrawerOpen()
    buildDrawer()
    renderDrawer()
    if (!wasOpen) trackViewCart()
    const overlay = document.getElementById('cart-drawer-overlay')
    const drawer = document.getElementById(DRAWER_ID)
    // Locking body alone isn't enough — on pages where <body> has no scroll
    // context of its own, the browser scrolls <html> instead, and that
    // scrollbar stays visible (and usable) right in the drawer's own
    // right-edge gap. Locking both keeps the page truly non-scrollable
    // while open, leaving only the drawer's own internal scrollbar (on
    // .cart-drawer-body) for when the item list overflows.
    document.documentElement.style.overflow = 'hidden'
    document.body.style.overflow = 'hidden'
    // The very first open builds the drawer (closed, transform: 100%) and
    // would otherwise add .open in the same synchronous tick, with no
    // flushed style in between for the browser to animate from — the
    // slide-in silently skips on that first click only (a later open
    // doesn't have this problem, since the drawer's already sitting there
    // closed, already flushed, from a prior close). Reading offsetHeight
    // forces a synchronous layout flush of the closed state right before
    // .open changes it, giving the transition a real starting point.
    void drawer.offsetHeight
    overlay.classList.add('open')
    drawer.classList.add('open')
    drawer.setAttribute('aria-hidden', 'false')
  }

  function closeDrawer() {
    const overlay = document.getElementById('cart-drawer-overlay')
    const drawer = document.getElementById(DRAWER_ID)
    if (!overlay || !drawer) return
    overlay.classList.remove('open')
    drawer.classList.remove('open')
    drawer.setAttribute('aria-hidden', 'true')
    document.documentElement.style.overflow = ''
    document.body.style.overflow = ''
  }

  // Truck/checkmark badge icon stays fixed at the end of the track — only
  // the fill width moves as the cart total grows, same as the Hears
  // reference this is modeled on. stroke="currentColor" so the badge's
  // CSS text color drives both icons (both are white; swap the badge's
  // own background instead of the icon color between locked/done).
  // The truck's y-coordinates are shifted -0.8 from Feather's original
  // "truck" icon proportions — its drawn content (wheels extending below
  // the cab/box) sits visually low within a plain 0-24 viewBox, which
  // read as off-center in this small a badge; this re-centers it so the
  // stroke-padded bounding box is symmetric top-to-bottom.
  const SHIPPING_TRUCK_ICON =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="3.7" width="15" height="13"/><polygon points="16 8.2 20 8.2 23 11.2 23 16.7 16 16.7 16 8.2"/><circle cx="5.5" cy="18.2" r="2.1"/><circle cx="18.5" cy="18.2" r="2.1"/></svg>'
  const SHIPPING_CHECK_ICON =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 7 9.5 17.5 4 12"/></svg>'

  function shippingBarHtml() {
    if (global.PilrCurrency && global.PilrCurrency.get() !== 'USD') return ''   // free shipping is for US orders; Managed Markets prices shipping elsewhere
    const total     = getCartTotal()
    const remaining = FREE_SHIPPING_THRESHOLD - total
    // Pre-order: every order ships free, so the bar is always full while something is in the cart
    // (restore the threshold with: remaining <= 0)
    const unlocked  = true
    const pct       = 100
    const msg       = "You're " + formatMoney(remaining) + ' away from free shipping.'
    if (unlocked) {
      return (
        '<div class="cart-drawer-perk">' +
          '<span class="cart-drawer-perk-icon">' +
            '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><polyline points="20 7 9.5 17.5 4 12" stroke="#7a8a94" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
          '</span>' +
          '<span class="cart-drawer-perk-text">Pre-orders get FREE shipping!</span>' +
        '</div>'
      )
    }
    return (
      '<p class="cart-drawer-shipping-msg">' + msg + '</p>' +
      '<div class="cart-drawer-shipping-bar">' +
        '<div class="cart-drawer-shipping-track">' +
          '<div class="cart-drawer-shipping-fill" style="width:' + pct + '%"></div>' +
        '</div>' +
        '<div class="cart-drawer-shipping-icon-col">' +
          '<div class="cart-drawer-shipping-icon' + (unlocked ? ' cart-drawer-shipping-icon--done' : '') + '">' +
            (unlocked ? SHIPPING_CHECK_ICON : SHIPPING_TRUCK_ICON) +
          '</div>' +
        '</div>' +
      '</div>'
    )
  }

  // The same product-card pictures used on the Shop all page, so the cart and the
  // "Exclusive offers" carousel look like the rest of the site. Looked up by product
  // id at render time (so carts saved earlier with older pictures pick them up too);
  // anything not listed keeps the picture it was added with.
  const CARD_IMAGE_BY_ID = {
    'classic-stack':        'images/lifestyle_section/Hand Render.png',
    'powder-pod':           'images/lifestyle_section/Powder Pod Card.png',
    'hybrid-pod':           'images/lifestyle_section/Large Pill Pod Card 2.png',
    'pill-pod':             'images/lifestyle_section/Small Pill Pod Card 2.png',
    'travel-scooper':       'images/lifestyle_section/Travel Scooper Card.png',
    'travel-scooper-free':  'images/lifestyle_section/Travel Scooper Card.png',
    'single-lid':           'images/lifestyle_section/Single Lid Card.webp',
    'single-lid-free':      'images/lifestyle_section/Single Lid Card.webp',
  }
  function cardImageFor(id, fallback) { return CARD_IMAGE_BY_ID[id] || fallback }

  // Shared row shell — image, name, price, blurb, and whatever qty-control
  // markup is passed in. Used for ordinary rows and both halves of a split
  // free-perk line (see perkDrawerRowsHtml) so all three stay visually
  // identical apart from their price/qty content.
  function drawerRowHtml(opts) {
    const href = opts.href
    return (
      '<div class="cart-drawer-item" data-key="' + opts.key + '">' +
        (href ? '<a class="cart-drawer-item-img" href="' + href + '">' : '<div class="cart-drawer-item-img">') +
          '<img src="' + cardImageFor(opts.key, opts.image) + '" alt="' + opts.title + '" />' +
        (href ? '</a>' : '</div>') +
        '<div class="cart-drawer-item-info">' +
          '<p class="cart-drawer-item-name">' + (href ? '<a href="' + href + '">' + opts.title + '</a>' : opts.title) + '</p>' +
          '<p class="cart-drawer-item-price">' + opts.priceInner + '</p>' +
          (opts.desc ? '<p class="cart-drawer-item-desc">' + opts.desc + '</p>' : '') +
        '</div>' +
        '<div class="cart-drawer-item-actions">' + opts.qtyHtml + '</div>' +
      '</div>'
    )
  }

  function qtyCtrlHtml(key, qty) {
    return (
      '<div class="cart-drawer-qty-ctrl">' +
        '<button type="button" class="cart-drawer-qty-btn" data-action="decrease" data-key="' + key + '">-</button>' +
        '<span class="cart-drawer-qty-val">' + qty + '</span>' +
        '<button type="button" class="cart-drawer-qty-btn" data-action="increase" data-key="' + key + '">+</button>' +
      '</div>'
    )
  }

  function drawerItemRowHtml(item) {
    const d = getItemDisplay(item)
    const priceInner = d.hasDiscount
      ? formatMoney(d.lineTotal) + '<span class="cart-item-price-strike">' + formatMoney(d.lineListTotal) + '</span>'
      : formatMoney(d.lineTotal)
    return drawerRowHtml({
      key: item.id,
      title: item.title,
      image: item.image,
      href: d.href,
      priceInner: priceInner,
      desc: CATALOG_BLURB_BY_ID[item.id] || PRODUCT_BLURB_BY_ID[item.id],
      qtyHtml: qtyCtrlHtml(item.id, item.quantity),
    })
  }

  // ── Free gifts with paid extras ──────────────────────────────────────────
  // The lid and scooper each show as ONE row with the same -/+ as the pods: the free units plus any bought ones.
  // "+" buys the real, paid Single Lid / Travel Scooper (an ordinary cart line, so it never counts toward the pod
  // tier or the free gifts); "-" takes bought ones away and stops at the free units.
  const EXTRA_PRODUCT = {
    lid:     { id: 'single-lid',     title: 'Single Lid',     image: 'images/lifestyle_section/Single Lid Card.webp' },
    scooper: { id: 'travel-scooper', title: 'Travel Scooper', image: 'images/lifestyle_section/Scooper.png' },
  }
  // -> { gifts: rows with free units, offer: rows to buy from zero, merged: ids of paid lines shown in a gift row }
  // A row: { id, title, image, free, quantity, total, listTotal, note }
  function getExtraRows(items) {
    const list = items || getCart().items
    const out = { gifts: [], offer: [], merged: [] }
    if (!list.length) return out
    const earned = P_.gifts(podQty(list))
    ;['lid', 'scooper'].forEach(kind => {
      const p = EXTRA_PRODUCT[kind]
      const line = list.find(i => i.id === p.id)
      const paid = line ? line.quantity : 0
      const free = earned[kind]
      const price = priceOf(kind)
      if (free) {
        const quantity = free + paid
        if (paid) out.merged.push(p.id)
        out.gifts.push({ ...p, free, quantity, total: money2(price * paid), listTotal: money2(price * quantity),
          note: paid ? free + ' free + ' + paid + ' extra at ' + formatMoney(price) : '' })
      } else if (kind === 'scooper' && !paid) {
        // No Powder Pod, so no free scooper: offer one. Once bought it is an ordinary line in "Your Items".
        out.offer.push({ ...p, free: 0, quantity: 0, total: price, listTotal: null, note: '' })
      }
    })
    return out
  }
  // One "+" (step 1) or "-" (step -1) on a lid or scooper row.
  function stepExtra(id, step) {
    const kind = Object.keys(EXTRA_PRODUCT).find(k => EXTRA_PRODUCT[k].id === id)
    if (!kind) return
    const line = getCart().items.find(i => i.id === id)
    if (line) updateQuantity(id, Math.max(0, line.quantity + step))
    else if (step > 0) addToCart({ ...EXTRA_PRODUCT[kind], price: priceOf(kind) }, 1)
  }
  // The same price line as a pod: what it costs, with the full price struck through when part of it is free.
  // gap: what the page's own pod rows put between the two prices (nothing in the drawer, a space on the cart page).
  function extraPriceHtml(row, strikeClass, gap) {
    return formatMoney(row.total) +
      (row.listTotal != null ? (gap || '') + '<span class="' + strikeClass + '">' + formatMoney(row.listTotal) + '</span>' : '')
  }

  // A lid or scooper row: the same as a pod row; "-" is off once only the free units are left.
  function drawerExtraRowHtml(row) {
    return drawerRowHtml({
      key: row.id,
      title: row.title,
      image: row.image,
      href: PRODUCT_PAGE_BY_ID[row.id] || null,
      priceInner: extraPriceHtml(row, 'cart-item-price-strike'),
      desc: row.note || CATALOG_BLURB_BY_ID[row.id],
      qtyHtml:
        '<div class="cart-drawer-qty-ctrl">' +
          '<button type="button" class="cart-drawer-qty-btn" data-extra="-1" data-key="' + row.id + '" aria-label="Remove one ' + row.title + '"' + (row.quantity <= row.free ? ' disabled' : '') + '>-</button>' +
          '<span class="cart-drawer-qty-val">' + row.quantity + '</span>' +
          '<button type="button" class="cart-drawer-qty-btn" data-extra="1" data-key="' + row.id + '" aria-label="Add one ' + row.title + '">+</button>' +
        '</div>',
    })
  }

  // ── "Exclusive offers" upsell carousel ───────────────────────────────────
  // The three single pods, surfaced here so someone can round out their order without leaving the drawer (the
  // scooper and lid have their own rows with -/+). Carries no state of its own;
  // offerPrice() below always reflects whatever's actually in the cart right now.
  const OFFER_PRODUCTS = [
    { id: 'pill-pod',   title: 'Small Pill Pod', image: 'images/lifestyle_section/Pill Pod Hero.png' },
    { id: 'hybrid-pod', title: 'Large Pill Pod', image: 'images/lifestyle_section/Hybrid Pod.png' },
    { id: 'powder-pod', title: 'Powder Pod',     image: 'images/lifestyle_section/Powder Pod Render.png' },
  ]
  // A single pod's offer price is what adding ONE MORE would actually cost right now.
  function offerPrice(id) {
    const qty = podQty(getCart().items)
    qty[id] = (qty[id] || 0) + 1
    return podPricing(qty).lines[id].unit
  }

  // The offer price, with the full price struck through next to it when a
  // bundle discount applies (i.e. the cart already has pods in it).
  function offerPriceHtml(id) {
    const price = offerPrice(id)
    const base = priceOf(id)
    if (price < base) {
      return formatMoney(price) + '<span class="cart-item-price-strike">' + formatMoney(base) + '</span>'
    }
    return formatMoney(price)
  }

  function offersHtml() {
    const cards = OFFER_PRODUCTS.map(p => {
      const href = PRODUCT_PAGE_BY_ID[p.id] || null
      return (
        '<div class="cart-drawer-offer-card">' +
          (href ? '<a class="cart-drawer-offer-img" href="' + href + '">' : '<div class="cart-drawer-offer-img">') +
            '<img src="' + cardImageFor(p.id, p.image) + '" alt="' + p.title + '" />' +
          (href ? '</a>' : '</div>') +
          '<div class="cart-drawer-offer-info">' +
            '<p class="cart-drawer-offer-name">' + (href ? '<a href="' + href + '">' + p.title + '</a>' : p.title) + '</p>' +
            '<p class="cart-drawer-offer-price">' + offerPriceHtml(p.id) + '</p>' +
          '</div>' +
          '<button type="button" class="cart-drawer-offer-add" data-offer-id="' + p.id + '">+ Add</button>' +
        '</div>'
      )
    }).join('')

    const chevronLeft  = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>'
    const chevronRight = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>'

    return (
      '<div class="cart-drawer-offers">' +
        '<div class="cart-drawer-offers-header">' +
          '<span>Exclusive offers to pair with your order!</span>' +
          '<div class="cart-drawer-offers-nav">' +
            '<button type="button" class="cart-drawer-offers-arrow" data-dir="-1" aria-label="Scroll offers left">' + chevronLeft + '</button>' +
            '<button type="button" class="cart-drawer-offers-arrow" data-dir="1" aria-label="Scroll offers right">' + chevronRight + '</button>' +
          '</div>' +
        '</div>' +
        '<div class="cart-drawer-offers-track" id="cart-drawer-offers-track">' + cards + '</div>' +
      '</div>'
    )
  }

  // Every renderDrawer() call rebuilds the footer's innerHTML from scratch
  // (quantities/subtotal have to, to stay current) — tracked separately so
  // the promo accordion doesn't silently re-collapse on the next qty or
  // remove click just because its DOM got replaced.
  const promoOpen = true   // the promo box is always open (no click needed)

  // Every description in the drawer is one line, all in the same size: the size is
  // the largest one (up to 12px) at which the longest description still fits
  // between its picture and the edge of the drawer, never below 9px.
  function fitDrawerDescriptions() {
    const drawer = document.getElementById(DRAWER_ID)
    if (!drawer) return
    const descs = drawer.querySelectorAll('.cart-drawer-item-desc')
    if (!descs.length) return
    const BASE = 12
    drawer.style.setProperty('--cart-desc-size', BASE + 'px')
    let scale = 1
    descs.forEach(d => {
      const item = d.closest('.cart-drawer-item')
      const info = d.parentElement
      const avail = item.getBoundingClientRect().right - info.getBoundingClientRect().left
      const need = d.scrollWidth
      if (avail > 0 && need > 0) scale = Math.min(scale, avail / need)
    })
    const size = Math.max(9, Math.floor(BASE * scale * 0.98 * 10) / 10)
    drawer.style.setProperty('--cart-desc-size', size + 'px')
  }
  window.addEventListener('resize', fitDrawerDescriptions)

  function renderDrawer() {
    const body = document.getElementById('cart-drawer-body')
    const footer = document.getElementById('cart-drawer-footer')
    const shipping = document.getElementById('cart-drawer-shipping')
    const countEl = document.getElementById('cart-drawer-count')
    if (!body || !footer) return

    const count = getCartCount()
    if (countEl) countEl.textContent = count > 0 ? count : ''

    const cart = getCart()
    if (cart.items.length === 0) {
      body.innerHTML = '<div class="cart-drawer-empty">Your cart is empty.</div>'
      footer.innerHTML = ''
      if (shipping) shipping.innerHTML = ''
      return
    }

    if (shipping) shipping.innerHTML = shippingBarHtml()

    const extras = getExtraRows(cart.items)
    const yourItemsHtml = cart.items.filter(i => !extras.merged.includes(i.id)).map(drawerItemRowHtml).join('')
    const freeGiftsHtml = extras.gifts.map(drawerExtraRowHtml).join('')
    const offerRowsHtml = extras.offer.map(drawerExtraRowHtml).join('')

    let html = ''
    if (yourItemsHtml) {
      html += '<div class="cart-drawer-section-label">Your Items</div>' + yourItemsHtml
    }
    if (freeGiftsHtml) {
      html += '<div class="cart-drawer-section-label cart-drawer-section-label--pill">Free gifts included with pre-order</div>' + freeGiftsHtml
    }
    if (offerRowsHtml) {
      html += '<div class="cart-drawer-section-label">Add to your order</div>' + offerRowsHtml
    }
    html += offersHtml()
    body.innerHTML = html

    const promo = getPromo()
    const state = getPromoState()
    const safeCode = promo ? String(promo.code).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';') : ''
    const pill = !promo ? ''
      : state === 'not-applicable' ? safeCode + ' does not apply to this cart'
      : state === 'unknown' ? safeCode + ' will be checked at checkout'
      : isHouseCode(promo.code) ? 'Extra ' + HOUSE_PERCENT + '% off unlocked'
      : state === 'checking' ? 'Checking ' + safeCode + '…'
      : safeCode + ' applied'
    const promoHtml = promo
      ? '<div class="cart-drawer-promo-applied"><span' + (state === 'not-applicable' ? ' class="is-off"' : '') + '>' + pill + '</span>' +
          '<button type="button" id="cart-drawer-promo-remove">Remove</button></div>'
      : '<div class="cart-drawer-promo' + (promoOpen ? ' open' : '') + '" id="cart-drawer-promo">' +
          '<div class="cart-drawer-promo-head">' +
            '<button type="button" class="cart-drawer-promo-toggle" id="cart-drawer-promo-toggle">' +
              '<span>Have a promo code?</span>' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>' +
            '</button>' +
            '<button type="button" class="cart-drawer-offer-btn" id="cart-drawer-offer-btn">Use &ldquo;<strong>FIRST1000</strong>&rdquo; for extra 20% off</button>' +
          '</div>' +
          '<div class="cart-drawer-promo-body">' +
            '<div class="cart-drawer-promo-body-inner">' +
              '<div class="cart-drawer-promo-row">' +
                '<input type="text" id="cart-drawer-promo-input" placeholder="Enter code" autocapitalize="characters" />' +
                '<button type="button" id="cart-drawer-promo-apply">Apply</button>' +
              '</div>' +
              '<p class="cart-drawer-promo-msg" id="cart-drawer-promo-msg">' + promoMessage + '</p>' +
            '</div>' +
          '</div>' +
        '</div>'
    const promoDiscount = getPromoDiscount()
    footer.innerHTML =
      promoHtml +
      (promoDiscount ? '<div class="cart-drawer-discount"><span>Promo (' + safeCode + ')</span><span>&minus;' + formatMoney(promoDiscount) + '</span></div>' : '') +
      '<div class="cart-drawer-subtotal">' +
        '<span>Total</span>' +
        '<span>' + formatMoney(getCartTotal() - promoDiscount) + '</span>' +
      '</div>' +
      '<button type="button" class="cart-drawer-checkout-btn" id="cart-drawer-checkout-btn">Checkout</button>' +
      '<p class="cart-drawer-refund-note">Pre-orders can be cancelled anytime before they ship for a full refund. <a href="./pre-order-refund-policy.html" target="_blank" rel="noopener">Pre-order refund policy</a></p>'

    const promoApply = document.getElementById('cart-drawer-promo-apply')
    if (promoApply) {
      const input = document.getElementById('cart-drawer-promo-input')
      const go = async () => { promoApply.disabled = true; promoApply.textContent = '…'; await applyPromoCode(input.value); renderDrawer() }
      promoApply.addEventListener('click', go)
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go() } })
    }
    const remove = document.getElementById('cart-drawer-promo-remove')
    if (remove) remove.addEventListener('click', () => { promoMessage = ''; setPromo(null); renderDrawer() })
    const offerBtn = document.getElementById('cart-drawer-offer-btn')
    if (offerBtn) offerBtn.addEventListener('click', async () => { offerBtn.disabled = true; await applyPromoCode('FIRST1000'); renderDrawer() })
    document.getElementById('cart-drawer-checkout-btn').addEventListener('click', () => {
      startCheckout(document.getElementById('cart-drawer-checkout-btn'))
    })
    fitDrawerDescriptions()
    requestAnimationFrame(fitDrawerDescriptions)
  }

  document.addEventListener('DOMContentLoaded', () => {
    const onCartPage = /(^|\/)cart\.html$/.test(location.pathname)
    document.querySelectorAll('.nav-cart-btn, .nav-cart-icon').forEach(el => {
      el.addEventListener('click', e => {
        if (onCartPage) return
        e.preventDefault()
        openDrawer()
      })
    })
  })

  // Keep an already-open drawer in sync if the cart changes from elsewhere
  // (e.g. localStorage updated in another tab).
  global.addEventListener('pilr:cart-updated', () => { if (isDrawerOpen()) renderDrawer() })

  // ── Expose public API ─────────────────────────────────────────────────────
  global.PilrCart = {
    get: getCart,
    add: addToCart,
    addMany,
    updateQuantity,
    remove: removeFromCart,
    count: getCartCount,
    total: getCartTotal,
    clear: clearCart,
    gifts: getGifts,
    extraRows: getExtraRows,
    extraPriceHtml,
    stepExtra,
    expand: expandList,
    startCheckout,
    formatMoney,
    getItemDisplay,
    getPromo,
    getPromoDiscount,
    // Applies a code from a page button; resolves to '' on success, otherwise the message to show.
    applyPromo: async (code, extra) => { await applyPromoCode(code, extra); return promoMessage },
    openDrawer,
    closeDrawer,
  }

  // Currency changed (or Shopify's prices arrived): reprice the saved cart in the new currency and redraw.
  function onCurrencyChanged() {
    const cart = getCart()
    if (cart.items.length) { repriceStackingPods(cart); saveCart(cart) }
    else global.dispatchEvent(new CustomEvent('pilr:cart-updated', { detail: cart }))
  }
  global.addEventListener('pilr:currency-changed', onCurrencyChanged)
  global.addEventListener('pilr:currency-ready', onCurrencyChanged)

  // Page-load events. GA4 view_cart (full cart page) and Shopify's product view wait for the shopper's currency and
  // Shopify's local prices (4 seconds at most), so the numbers match what is on screen. GA4 view_item does not wait:
  // it is always the US list price in USD, sent at once so a quick exit is still counted.
  function whenPricesSettled(run) {
    let done = false
    const go = () => { if (!done) { done = true; run() } }
    global.addEventListener('pilr:currency-ready', () => {
      const c = global.PilrCurrency
      if (!c || c.get() === 'USD' || c.state.prices[c.country()]) go()
    })
    global.addEventListener('pilr:currency-changed', e => { if (e.detail && e.detail.prices) go() })
    setTimeout(go, 4000)
  }
  const pageName = location.pathname.replace(/\/$/, '').split('/').pop().replace(/\.html$/, '')
  const viewedId = Object.keys(GA_PRODUCT).find(id => PRODUCT_PAGE_BY_ID[id] === pageName + '.html')
  const usdPrice = id => id === 'classic-stack'
    ? P_.pods({ 'pill-pod': 1, 'hybrid-pod': 1, 'powder-pod': 1 }, P_.USD, 'USD').total
    : P_.USD[FLAT_PRICE_KEY[id] || id]
  if (viewedId) track('view_item', [{ id: viewedId, price: usdPrice(viewedId), quantity: 1 }], 'USD')
  // Build Your System is one item of its own. It has no price until the shopper picks pods, so none is sent.
  if (pageName === 'build-your-system') {
    try { global.gtag('event', 'view_item', { currency: 'USD', items: [{ item_id: 'build-your-system', item_name: 'Build Your System', quantity: 1 }] }) } catch (_) {}
  }
  // Shopify PRODUCT_VIEW: the three pod pages and the Full Stack page.
  const SHOPIFY_VIEWS = ['pill-pod', 'hybrid-pod', 'powder-pod', 'classic-stack']
  if (SHOPIFY_VIEWS.includes(viewedId)) whenPricesSettled(() => shopifyEvent('product_view', [{ id: viewedId, price: priceOf(viewedId), quantity: 1 }]))
  if (pageName === 'cart') whenPricesSettled(trackViewCart)
  migrateCart()
  // A code left over from an earlier visit does not stay on an empty cart.
  if (!getCart().items.length && getPromo()) setPromo(null)
})(window)

// Currency picker + country detection (own file so the rates/picker can change without touching the cart).
;(function () { var s = document.createElement('script'); s.src = '/pilr-currency.js?v=20261128a'; document.head.appendChild(s) })()
