// The ONE place for pod prices, tiers, free gifts and rounding. Used by the cart, the product pages, Build Your
// System and the draft-order fallback (netlify/functions/create-checkout.mjs). The tier percentages must match
// Shopify's automatic discounts, which do the real pricing at checkout.
;(function (global) {
  var POD_IDS = ['pill-pod', 'hybrid-pod', 'powder-pod']
  var USD = { 'pill-pod': 24, 'hybrid-pod': 28, 'powder-pod': 32, scooper: 11, lid: 9 }
  var TIER_PERCENT = [0, 0, 10, 19.07, 22, 25, 28]   // by total pods, 6+ capped; 19.07 makes one of each exactly $68.00

  function percentFor(pods) { return TIER_PERCENT[Math.min(pods, TIER_PERCENT.length - 1)] }
  // Smallest unit of a currency: 100 for dollars, 1 for yen.
  function scale(currency) {
    try { return Math.pow(10, new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD' }).resolvedOptions().maximumFractionDigits) } catch (_) { return 100 }
  }
  // Shopify rounds every discount DOWN: per unit for a tier, on the order total for a code.
  // Whole-number arithmetic, so no floating point error can move a cent.
  function floorPercent(minor, percent) { return Math.floor(minor * Math.round(percent * 100) / 10000) }

  // qty: { 'pill-pod': n, 'hybrid-pod': n, 'powder-pod': n }. prices: unit prices in `currency` (default USD).
  function pods(qty, prices, currency) {
    prices = prices || USD
    var s = scale(currency)
    var count = POD_IDS.reduce(function (n, id) { return n + (qty[id] || 0) }, 0)
    var percent = percentFor(count)
    var lines = {}, total = 0, list = 0
    POD_IDS.forEach(function (id) {
      var unit = Math.round(prices[id] * s)
      var off = floorPercent(unit, percent)
      var n = qty[id] || 0
      lines[id] = { quantity: n, list: unit / s, unit: (unit - off) / s, off: off / s, total: (unit - off) * n / s }
      total += (unit - off) * n
      list += unit * n
    })
    return { count: count, percent: percent, lines: lines, total: total / s, list: list / s }
  }
  function codeDiscount(amount, percent, currency) {
    var s = scale(currency)
    return floorPercent(Math.round(amount * s), percent) / s
  }
  // Free with pods: one lid for every 3 pods (rounded up); one scooper when there is a Powder Pod.
  function gifts(qty) {
    var count = POD_IDS.reduce(function (n, id) { return n + (qty[id] || 0) }, 0)
    return { lid: Math.ceil(count / 3), scooper: qty['powder-pod'] > 0 ? 1 : 0 }
  }
  // The note on the order, e.g. "2 free lids + 1 free scooper" ('' when nothing is free).
  function includesText(g) {
    return [g.lid ? g.lid + ' free lid' + (g.lid > 1 ? 's' : '') : '', g.scooper ? g.scooper + ' free scooper' : ''].filter(Boolean).join(' + ')
  }

  global.PilrPricing = { POD_IDS: POD_IDS, USD: USD, TIER_PERCENT: TIER_PERCENT, percentFor: percentFor, pods: pods, codeDiscount: codeDiscount, gifts: gifts, includesText: includesText }
})(typeof window !== 'undefined' ? window : globalThis)
