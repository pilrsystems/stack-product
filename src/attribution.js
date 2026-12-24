/* ─────────────────────────────────────────────
   Where the buyer came from. This is a CLASSIC script, not a module: vite.config.js minifies it and puts it inline
   at the very top of the <head> of every page, so it runs before anything else can fail or be slow.
   Shopify cannot see this (checkout is on checkout.pilrsystems.com), so it is kept in the browser and the cart
   carries it to the order (public/pilr-cart.js, public/pilr-source.js).

   Saved in four places at once, so one blocked or failing place never loses it: a cookie, localStorage,
   sessionStorage and this page's memory.
     pilr_attribution  cookie, 30 days. The ORIGINAL attributes (same rules as before):
                       a new non-empty utm_ value replaces the saved one, referrer and landing_page describe the
                       latest arrival.
     pilr_src          cookie, 30 days. { l: last click, d: Meta ad }
     pilr_attr         localStorage + sessionStorage copy of { a, l, d }

   l  last click: the latest NON-direct visit (a utm_ link, an ad id, fbclid, or another website). Replaced, never merged.
        s source, m medium, c campaign, n content, e term, i ad id, f 1 if fbclid, r referrer, p page path, t time
   d  the latest Meta ad click, kept on its own for 7 days. Only a NEWER Meta ad click replaces it: email, bio, Google
      and direct visits never do. It is a Meta ad only if utm_source is facebook/instagram/meta AND utm_medium is paid,
      OR ad_id is present. fbclid alone is NOT an ad (organic Instagram links have it too).
        n ad name (utm_content), e ad set (utm_term), c campaign, i ad_id, s source, t click time
      Email links can bring the ad back in a new browser: pilr_ad, pilr_adset, pilr_ad_id, pilr_ad_time.

   Visit path (kept separately, so it can never push out or break the above):
     pilr_path         cookie + localStorage, 30 days. { s: [steps], u: time }. At most 8 steps, oldest first; with more,
                       the first and the latest 7 are kept. A step is one REAL new arrival, in the same short shape as l.
                       Not an arrival: moving between our own pages, coming back from checkout, a refresh, the back
                       button (even with utm_ values still in the URL), or a direct visit. Naming the steps happens in
                       public/pilr-source.js with the same rules as the order note.

   Nothing here may ever break a page.
──────────────────────────────────────────────── */
;(function (w) {
  if (w.PilrAttr) return
  var DAY = 864e5
  var AD_MS = 7 * DAY
  var SKEW = 3e5                      // a time up to 5 minutes ahead is clock drift; further ahead is not believed
  var C_LEGACY = 'pilr_attribution'
  var C_SRC = 'pilr_src'
  var STORE = 'pilr_attr'
  var MAX_AGE = 2592000               // 30 days
  var UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']
  var C_PATH = 'pilr_path'
  var PATH_MAX = 8
  var PATH_MS = 30 * DAY
  var mem = null                      // what this page last saved (works when cookies and storage are blocked)
  var pathMem = null

  var clip = function (t, n) { return String(t == null ? '' : t).slice(0, n).replace(/[\uD800-\uDBFF]$/, '') }
  // Untrusted text from a link: no HTML, no control characters, limited length.
  var clean = function (t, n) { return clip(String(t == null ? '' : t).replace(/<[^>]*>/g, '').replace(/[<>\u0000-\u001f\u007f]/g, '').trim(), n) }
  var prune = function (o) { for (var k in o) if (!o[k] && o[k] !== 0) delete o[k]; return o }

  // Our own pages, including checkout.pilrsystems.com (coming back from checkout is not a new arrival).
  function isOwn(url) {
    try {
      var h = new URL(url).hostname
      return h === w.location.hostname || h === 'pilrsystems.com' || /\.pilrsystems\.com$/.test(h)
    } catch (e) { return false }
  }

  // A time as milliseconds: milliseconds, seconds, or a date text. 0 when it is not a time.
  function parseTime(v) {
    v = String(v == null ? '' : v).trim()
    if (!v) return 0
    var n = /^\d+$/.test(v) ? +v : Date.parse(v)
    if (!(n > 0)) return 0
    return n < 1e11 ? n * 1000 : n
  }

  function adOk(d, t) { return !!(d && d.t > 0 && d.t <= t + SKEW && t - d.t < AD_MS && (d.n || d.i)) }

  function readCookie(name) {
    try {
      var f = document.cookie.split('; ').filter(function (c) { return c.indexOf(name + '=') === 0 })[0]
      return f ? JSON.parse(decodeURIComponent(f.slice(name.length + 1))) : null
    } catch (e) { return null }
  }
  // A cookie over about 4 KB is thrown away by the browser, silently. Drop the long parts first so the short ones stay.
  function writeCookie(name, obj, droppable) {
    try {
      var text = encodeURIComponent(JSON.stringify(obj)), i = 0
      while (text.length > 3000 && i < droppable.length) {
        obj = Object.assign({}, obj)
        delete obj[droppable[i++]]
        text = encodeURIComponent(JSON.stringify(obj))
      }
      document.cookie = name + '=' + text + '; Path=/; Max-Age=' + MAX_AGE + '; SameSite=Lax' + (w.location.protocol === 'https:' ? '; Secure' : '')
    } catch (e) {}
  }
  function readStore(kind) {
    try { var s = w[kind].getItem(STORE); return s ? JSON.parse(s) : null } catch (e) { return null }
  }
  function writeStore(kind, obj) {
    try { w[kind].setItem(STORE, JSON.stringify(obj)) } catch (e) {}
  }

  // What is saved now: for each of a, l, d the newest copy found, cookie first. `via` says where the first one came from.
  function load() {
    var src = readCookie(C_SRC) || {}
    var sources = [
      ['cookie', { a: readCookie(C_LEGACY), l: src.l, d: src.d }],
      ['local', readStore('localStorage')],
      ['session', readStore('sessionStorage')],
      ['memory', mem],
    ]
    var out = { via: '' }
    ;['a', 'l', 'd'].forEach(function (k) {
      var best = null
      sources.forEach(function (s) {
        var v = s[1] && s[1][k]
        if (v && typeof v === 'object' && (!best || (v.t || 0) > (best.v.t || 0))) best = { v: v, via: s[0] }
      })
      if (best) { out[k] = best.v; out.via = out.via || best.via }
    })
    return out
  }

  function save(st) {
    mem = { a: st.a, l: st.l, d: st.d }
    if (st.a) writeCookie(C_LEGACY, st.a, ['referrer', 'landing_page'])
    if (st.l || st.d) writeCookie(C_SRC, prune({ l: st.l, d: st.d }), [])
    writeStore('localStorage', mem)
    writeStore('sessionStorage', mem)
  }

  // ── the visit path ──────────────────────────────────────────────────────────
  // One step, cut to a small size. Everything in it is untrusted text.
  function step(o) {
    if (!o || typeof o !== 'object') return null
    var t = +o.t > 0 ? +o.t : 0
    var x = prune({ s: clean(o.s, 40), m: clean(o.m, 20), c: clean(o.c, 30), n: clean(o.n, 20), i: clean(o.i, 12), f: o.f ? 1 : '', r: clean(o.r, 40), t: t || '' })
    return x.s || x.m || x.c || x.n || x.i || x.f || x.r ? x : null
  }
  var origin = function (u) { try { return new URL(u).origin } catch (e) { return clip(u, 40) } }
  var sameStep = function (a, b) { return ['s', 'm', 'c', 'n', 'i', 'f', 'r'].every(function (k) { return (a[k] || '') === (b[k] || '') }) }

  function cleanPath(p, t) {
    if (!p || typeof p !== 'object' || !Array.isArray(p.s)) return null
    var steps = p.s.map(step).filter(function (x) { return x && !(x.t && t - x.t > PATH_MS) })
    return { s: steps, u: +p.u > 0 ? +p.u : 0 }
  }
  // The newest saved copy (cookie, localStorage or this page), or null if there is none.
  function readPath(t) {
    var found = null
    ;[readCookie(C_PATH), readStore2(C_PATH, 'localStorage'), pathMem].forEach(function (c) {
      var p = cleanPath(c, t)
      if (p && (!found || p.u > found.u)) found = p
    })
    return found
  }
  function readStore2(key, kind) {
    try { var v = w[kind].getItem(key); return v ? JSON.parse(v) : null } catch (e) { return null }
  }
  function writePath(p) {
    pathMem = p
    try { w.localStorage.setItem(C_PATH, JSON.stringify(p)) } catch (e) {}
    var q = p
    while (q.s.length > 2 && encodeURIComponent(JSON.stringify(q)).length > 1800) q = { s: [q.s[0]].concat(q.s.slice(2)), u: q.u }   // stays small: drops from the middle
    writeCookie(C_PATH, q, [])
  }

  // For a visitor who already has saved data but no path yet: start from the saved ad and last click, in time order.
  // A step with no time stays without one (the old click time is unknown): it is never counted as a recent ad.
  function seed(st) {
    var steps = [], a = st && st.a, l = st && st.l, d = st && st.d
    if (d) steps.push(step({ s: 'meta', m: 'paid', n: d.n, i: d.i, t: d.t }))
    if (l && !(d && l.t && l.t === d.t)) steps.push(step(l))
    if (!l && !d && a && (a.utm_source || a.referrer)) steps.push(step({ s: a.utm_source, m: a.utm_medium, c: a.utm_campaign, n: a.utm_content, r: a.referrer ? origin(a.referrer) : '' }))
    return steps.filter(Boolean).sort(function (x, y) { return (x.t || 0) - (y.t || 0) })
  }

  // c: { arrival, click, restored, t, prev }. Never lets a problem here reach the rest.
  function trackPath(c) {
    var p = readPath(c.t), steps = p ? p.s : seed(c.prev)
    var changed = !p
    if (c.arrival) {
      var add = []
      // An email link that brought the ad back: the ad comes first, unless this browser already has that ad click.
      if (c.restored && !steps.some(function (x) { return x.t === c.restored.t && (x.i || x.n) })) add.push(step({ s: 'meta', m: 'paid', n: c.restored.n, i: c.restored.i, t: c.restored.t }))
      add.push(step(c.click))
      add.forEach(function (x) {
        if (!x) return
        var last = steps[steps.length - 1]
        if (last && sameStep(last, x)) { if (x.t) last.t = x.t } else steps.push(x)   // the same click again is one step
      })
      changed = true
    }
    if (steps.length > PATH_MAX) steps = [steps[0]].concat(steps.slice(-(PATH_MAX - 1)))
    if (changed && steps.length) writePath({ s: steps, u: c.t })
  }
  function navType() {
    try {
      var n = w.performance.getEntriesByType('navigation')[0]
      if (n && n.type) return n.type
      var t = w.performance.navigation && w.performance.navigation.type
      return t === 1 ? 'reload' : t === 2 ? 'back_forward' : 'navigate'
    } catch (e) { return 'navigate' }
  }

  // Looks at one page view and updates what is saved. o (for tests): { now, href, referrer }.
  function capture(o) {
    o = o || {}
    var t = o.now || Date.now()
    var href = o.href || w.location.href
    var ref = o.referrer != null ? o.referrer : document.referrer
    var q = new URL(href).searchParams
    var prev = load()
    var st = { a: prev.a, l: prev.l, d: prev.d, via: prev.via }
    var changed = false
    var restored = null

    var utms = {}, count = 0
    UTM.forEach(function (k) {
      var v = clip((q.get(k) || '').trim(), 150)
      if (v) { utms[k] = v; count++ }
    })
    var external = ref && !isOwn(ref) ? ref : ''
    var adId = clean(q.get('ad_id'), 40)
    var fb = !!q.get('fbclid')

    // The original attributes: written on the first visit, a link with utm_ values, or a visit from another website.
    if (!prev.a || external || count) {
      st.a = Object.assign({}, prev.a, utms, { referrer: clip(external, 500), landing_page: clip(href, 500), t: t })
      changed = true
    }

    // Last click: the latest visit that did not come straight in.
    if (count || adId || fb || external) {
      st.l = prune({
        s: clean(q.get('utm_source'), 80), m: clean(q.get('utm_medium'), 80), c: clean(q.get('utm_campaign'), 80),
        n: clean(q.get('utm_content'), 80), e: clean(q.get('utm_term'), 80), i: adId, f: fb ? 1 : '',
        r: clip(external, 80), p: clip(new URL(href).pathname, 80), t: t,
      })
      changed = true
    }

    // The ad: a Meta ad click replaces the saved one. A link in an email may bring one back (only if newer).
    var source = (q.get('utm_source') || '').trim().toLowerCase()
    var medium = (q.get('utm_medium') || '').trim().toLowerCase()
    if ((/^(facebook|instagram|meta)$/.test(source) && medium === 'paid') || adId) {
      st.d = prune({ n: clean(q.get('utm_content'), 100), e: clean(q.get('utm_term'), 100), c: clean(q.get('utm_campaign'), 100), i: adId, s: clean(source, 20), t: t })
      changed = true
    } else {
      // A template that prints a missing value as the word None / null / undefined means "blank".
      var nul = function (v) { return /^(none|null|undefined)$/i.test(v) ? '' : v }
      var rn = nul(clean(q.get('pilr_ad'), 100)), re = nul(clean(q.get('pilr_adset'), 100)), ri = nul(clean(q.get('pilr_ad_id'), 40)), rt = parseTime(q.get('pilr_ad_time'))
      var fresh = rt > 0 && rt <= t + SKEW && t - rt < AD_MS
      if ((rn || ri) && fresh && !(adOk(st.d, t) && st.d.t >= rt)) {
        st.d = prune({ n: rn, e: re, i: ri, t: rt })
        restored = st.d
        changed = true
      }
    }

    if (changed || !readCookie(C_LEGACY)) save(st)   // also puts the cookie back when only the other copies survived
    else mem = { a: st.a, l: st.l, d: st.d }

    // The path: a step only for a REAL new arrival. Not our own pages or checkout (own referrer), not a reload or the
    // back button (the URL can still hold utm_ values), not a direct visit. In its own try: it can never affect the above.
    try {
      var nav = o.navType || navType()
      var arrival = (nav === 'navigate' || nav === 'prerender') && !(ref && isOwn(ref)) && !!(count || adId || fb || external)
      trackPath({
        t: t, prev: prev, arrival: arrival, restored: restored,
        click: arrival ? { s: q.get('utm_source'), m: q.get('utm_medium'), c: q.get('utm_campaign'), n: q.get('utm_content'), i: adId, f: fb, r: external ? origin(external) : '', t: t } : null,
      })
    } catch (e) { /* the path is optional */ }
    return st
  }

  // For the Klaviyo profile: the ad, if it is still valid.
  function klaviyoProps() {
    var d = load().d
    if (!adOk(d, Date.now())) return {}
    return prune({ pilr_ad: d.n, pilr_adset: d.e, pilr_ad_id: d.i, pilr_ad_time: new Date(d.t).toISOString() })
  }

  w.PilrAttr = {
    capture: capture, load: load, adOk: adOk, klaviyoProps: klaviyoProps, AD_MS: AD_MS,
    path: function () { try { var p = readPath(Date.now()); return p ? p.s : [] } catch (e) { return null } },   // null: the path is broken, leave it out
    seed: function (st) { try { return seed(st) } catch (e) { return [] } },
  }
  try { capture() } catch (e) { /* tracking must never break a page */ }
})(window)
