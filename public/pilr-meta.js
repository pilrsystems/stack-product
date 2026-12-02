// Meta (Facebook) pixel for the site. Loaded in the <head> of every page, next to the GA4 tag.
// EVERY event goes through pilrMeta.track(), which gives it a unique eventID, so a server-side Conversions API
// can later send the same event with the same ID and Meta counts it once.
// The site sends PageView, ViewContent and AddToCart only (ViewContent and AddToCart also server side, see sendServer below). It must NOT send InitiateCheckout or Purchase:
// Shopify's Facebook & Instagram app sends those from checkout, to the same pixel.

// ── Meta's standard base code ───────────────────────────────────────────────
!function(f,b,e,v,n,t,s)
{if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};
if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];
s.parentNode.insertBefore(t,s)}(window, document,'script',
'https://connect.facebook.net/en_US/fbevents.js');

;(function (global) {
  var PIXEL_ID = '929197486722158'
  if (global.pilrMeta) return   // once per page load

  function eventId() {
    var c = global.crypto
    if (c.randomUUID) return c.randomUUID()
    // Older browsers: the same kind of random ID, built by hand.
    return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, function (d) { return (d ^ c.getRandomValues(new Uint8Array(1))[0] & 15 >> d / 4).toString(16) })
  }
  // Server side (Conversions API): ViewContent and AddToCart are also posted to /api/meta-event with the SAME eventID, so
  // Meta counts each once. Not PageView, and never the checkout events (Shopify's app sends those).
  var SERVER = { ViewContent: 1, AddToCart: 1 }
  function cookie(name) {
    var m = ('; ' + document.cookie).split('; ' + name + '=')
    return m.length === 2 ? m.pop().split(';').shift() : ''
  }
  function fbcFromUrl() {
    var m = /[?&]fbclid=([^&#]+)/.exec(global.location.search)
    return m ? 'fb.1.' + Date.now() + '.' + m[1] : ''
  }
  function sendServer(name, params, id) {
    var body = { event_name: name, event_id: id, event_time: Math.floor(Date.now() / 1000), event_source_url: global.location.href, custom_data: params || {} }
    var tries = 0
    // Meta only matches the two copies (same eventID) reliably when the server copy arrives AFTER the browser copy, so it
    // is sent 2 s later (not in the same instant). Also gives the pixel time to set the _fbp cookie: waits for it up to 1.5 s more.
    setTimeout(function go() {
      var fbp = cookie('_fbp')
      if (!fbp && tries++ < 15) return setTimeout(go, 100)
      body.fbp = fbp || undefined
      body.fbc = cookie('_fbc') || fbcFromUrl() || undefined
      try { global.fetch('/api/meta-event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true }).catch(function () {}) } catch (_) {}
    }, 2000)
  }
  // The one way an event is sent. Never lets the pixel break the page or the cart.
  function track(name, params) {
    try {
      var id = eventId()
      global.fbq('track', name, params || {}, { eventID: id })
      if (SERVER[name]) sendServer(name, params, id)
      return id
    } catch (_) {}
  }

  // Content IDs are Shopify variant IDs: the real products' IDs (also on previews). Prices are US dollars.
  function variants() { return global.PilrStorefront.variantsFor('pilrsystems.com') }
  var USD_KEY = { 'travel-scooper': 'scooper', 'single-lid': 'lid' }

  // Called by pilr-cart.js with [{ product: { id }, quantity }] as items go into the cart. Everything added by one
  // click is sent as ONE AddToCart, priced after the whole click is in the cart (so the pod tier is the final one).
  var pending = null
  function cartAdded(list) {
    try {
      if (!pending) { pending = {}; Promise.resolve().then(sendAdded) }
      list.forEach(function (w) { pending[w.product.id] = (pending[w.product.id] || 0) + w.quantity })
    } catch (_) {}
  }
  function sendAdded() {
    var added = pending
    pending = null
    try {
      var P = global.PilrPricing, V = variants(), inCart = {}
      global.PilrCart.get().items.forEach(function (i) { inCart[i.id] = (inCart[i.id] || 0) + i.quantity })
      var pods = P.pods(inCart)   // US dollar unit prices at the cart's pod tier
      var contents = [], value = 0
      Object.keys(added).forEach(function (id) {
        if (!V[id]) return   // no Shopify variant for it: send nothing rather than guess
        var unit = P.POD_IDS.indexOf(id) !== -1 ? pods.lines[id].unit : P.USD[USD_KEY[id]]
        contents.push({ id: V[id], quantity: added[id] })
        value += unit * added[id]
      })
      if (!contents.length) return
      track('AddToCart', { content_type: 'product', content_ids: contents.map(function (c) { return c.id }), contents: contents, value: Math.round(value * 100) / 100, currency: 'USD' })
    } catch (_) {}
  }

  // ViewContent on the four product pages. The Full Stack page shows one of each pod, which is also what goes
  // into the cart, so it reports the three pod variants.
  var VIEWS = {
    'small-pill-pod': { name: 'Small Pill Pod', pods: ['pill-pod'] },
    'large-pill-pod': { name: 'Large Pill Pod', pods: ['hybrid-pod'] },
    'powder-pod':     { name: 'Powder Pod', pods: ['powder-pod'] },
    'full-stack':     { name: 'Full Stack', pods: ['pill-pod', 'hybrid-pod', 'powder-pod'] },
  }
  function viewContent() {
    try {
      var view = VIEWS[global.location.pathname.replace(/\/$/, '').split('/').pop().replace(/\.html$/, '')]
      if (!view) return
      var qty = {}
      view.pods.forEach(function (id) { qty[id] = 1 })
      track('ViewContent', { content_type: 'product', content_ids: view.pods.map(function (id) { return variants()[id] }), content_name: view.name, value: global.PilrPricing.pods(qty).total, currency: 'USD' })
    } catch (_) {}
  }

  global.pilrMeta = { track: track, cartAdded: cartAdded }
  global.fbq('set', 'autoConfig', false, PIXEL_ID)   // no automatic button-click or page-metadata events: only ours
  global.fbq('init', PIXEL_ID)
  track('PageView')
  // The product scripts come at the end of the page, so wait for them.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', viewContent); else viewContent()
})(window)
