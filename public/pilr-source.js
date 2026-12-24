// Order source label and the cart attributes that carry it. Loaded in the <head> of every page (vite.config.js).
// The saved data comes from src/attribution.js (window.PilrAttr). Everything here is best effort: collect() never throws
// and never takes longer than about one second, so tracking can never hold up checkout.
;(function (global) {
  var AD_MS = 7 * 864e5
  var NOTE_END = ' | Pre-order'
  var LEGACY = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'referrer', 'landing_page']
  var PLATFORMS = [
    [/google/, 'Google'], [/bing/, 'Bing'], [/duckduckgo/, 'DuckDuckGo'], [/yahoo/, 'Yahoo'],
    [/instagram|(^|[^a-z])ig([^a-z]|$)/, 'Instagram'], [/facebook|(^|[^a-z])fb([^a-z]|$)/, 'Facebook'], [/tiktok/, 'TikTok'],
    [/youtube|youtu\.be/, 'YouTube'], [/pinterest/, 'Pinterest'], [/reddit/, 'Reddit'], [/linkedin/, 'LinkedIn'],
    [/twitter|(^|[^a-z.])x\.com|^t\.co$/, 'X'],
  ]
  var lower = function (s) { return String(s == null ? '' : s).trim().toLowerCase() }
  var clip = function (t, n) { return String(t == null ? '' : t).slice(0, n).replace(/[\uD800-\uDBFF]$/, '') }

  function platform(text) {
    var s = lower(text)
    for (var i = 0; i < PLATFORMS.length; i++) if (PLATFORMS[i][0].test(s)) return PLATFORMS[i][1]
    return ''
  }
  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, '') } catch (e) { return clip(url, 40) }
  }
  // How the latest click arrived, when it came from our own messages.
  function kindOf(l) {
    if (!l) return ''
    var s = lower(l.s), m = lower(l.m), c = lower(l.c)
    if (s === 'sms' || (s === 'klaviyo' && m === 'sms')) return 'text'
    if (s === 'klaviyo') return /^welcome/.test(c) ? 'welcome' : 'email'
    return ''
  }
  function adValid(d, now) { return !!(d && d.t > 0 && d.t <= now + 3e5 && now - d.t < AD_MS && (d.n || d.i)) }

  // A visitor from before this version has only the old cookie (st.a) and no saved last click or ad. Build the last click
  // from its utm_ values and referrer. It is NOT saved and gets NO time: the old click time is unknown, so it can never
  // count as a Meta ad from the last 7 days.
  function legacyClick(st) {
    var a = st && !st.l && !st.d && st.a
    if (!a) return null
    var l = { s: a.utm_source || '', m: a.utm_medium || '', c: a.utm_campaign || '', n: a.utm_content || '', r: clip(a.referrer || '', 80) }
    return l.s || l.r ? l : null
  }
  // A paid Meta click: source facebook/instagram/meta with medium paid, or an ad id.
  function metaPaid(l) { return !!l && ((/^(facebook|instagram|meta)$/.test(lower(l.s)) && lower(l.m) === 'paid') || !!l.i) }

  // THE one set of rules that names a single click (utm_ values, ad id, fbclid, referrer). The order note and the visit
  // path both use it, so they can never disagree on a source. `meta` is what a paid Meta click is called: the note passes
  // 'EARLIER META AD' (its current-ad case is handled before), the path passes 'META AD' and checks the age itself.
  function nameOf(l, meta) {
    if (!l) return ''
    var kind = kindOf(l)
    if (kind === 'welcome') return 'WELCOME EMAIL'
    if (kind === 'email') return 'EMAIL'
    if (kind === 'text') return 'TEXT'
    var s = lower(l.s), m = lower(l.m)
    if ((lower(l.c) === 'bio' || lower(l.n) === 'link_in_bio') && /instagram|tiktok/.test(s)) return /tiktok/.test(s) ? 'TIKTOK BIO' : 'INSTAGRAM BIO'
    if (metaPaid(l)) return meta
    if (s) return (platform(s) && !/paid|cpc|ppc/.test(m)) ? 'ORGANIC: ' + platform(s) : 'OTHER: ' + clip(l.s, 60)
    if (l.r) return platform(hostOf(l.r)) ? 'ORGANIC: ' + platform(hostOf(l.r)) : 'OTHER: ' + hostOf(l.r)
    if (l.f) return 'ORGANIC: Instagram / Facebook'   // fbclid alone: Meta, but not proof of an ad
    return ''
  }

  // The visit path: the saved visits (oldest first) named by nameOf, a step only when the name changes. A Meta ad is
  // "META AD" only while its click is under 7 days old; an unknown or older date is "EARLIER META AD".
  function pathOf(steps, now) {
    var names = []
    steps.forEach(function (x) {
      var n = nameOf(x, 'META AD')
      if (n === 'META AD' && !(x.t > 0 && x.t <= now + 3e5 && now - x.t < AD_MS)) n = 'EARLIER META AD'
      if (n && names[names.length - 1] !== n) names.push(n)
    })
    if (!names.length) return 'DIRECT / UNKNOWN'
    // Under 255 characters: if it is too long, drop steps from the middle (the first and the latest are kept).
    while (names.join(' > ').length > 255 && names.length > 2) names.splice(1, 1)
    return clip(names.join(' > '), 255)
  }
  // Never throws. Null (no attribute) if the saving script or the path is not there.
  function pathAttribute(st, now) {
    try {
      var A = global.PilrAttr
      if (!A || typeof A.path !== 'function') return null
      var steps = A.path()
      if (!Array.isArray(steps)) return null
      if (!steps.length && typeof A.seed === 'function') steps = A.seed(st || {}) || []
      return pathOf(steps, now)
    } catch (e) { return null }
  }

  // st: { a, l, d } as saved by src/attribution.js. Returns the label and the pieces of it.
  function describe(st, now) {
    st = st || {}
    now = now || Date.now()
    var l = st.l || legacyClick(st), d = adValid(st.d, now) ? st.d : null, kind = kindOf(l)
    var lastClick = ''
    if (l) lastClick = [l.s, l.m, l.c].filter(Boolean).join(' / ') || (l.r ? hostOf(l.r) : '') || (l.f ? 'fbclid only' : '')
    var out = { label: '', order_source: '', ad_name: '', ad_set: '', last_click: lastClick }

    if (d) {
      out.order_source = { welcome: 'META AD + WELCOME EMAIL', email: 'META AD + EMAIL', text: 'META AD + TEXT' }[kind] || 'META AD'
      out.ad_name = d.n || ''
      out.ad_set = d.e || ''
      out.label = out.order_source + ': ' + (d.n || d.i)
      return out
    }
    var plain = nameOf(l, 'EARLIER META AD')
    if (plain === 'EARLIER META AD') {
      // A paid Meta click that is older than 7 days, or whose date is unknown. Anything newer (email, bio, ...) was named above.
      var e = st.d || {}
      out.order_source = plain
      out.ad_name = e.n || l.n || ''
      out.ad_set = e.e || l.e || ''
      out.label = plain + ': ' + (out.ad_name || e.i || l.i || 'unknown')
      return out
    }
    out.order_source = out.label = plain || 'DIRECT / UNKNOWN'
    return out
  }

  // The original attributes, as before (src/attribution.js keeps the same rules).
  function legacyAttributes(a) {
    if (!a) return []
    return LEGACY.reduce(function (list, key) {
      var v = typeof a[key] === 'string' ? a[key].trim().slice(0, 500) : ''
      if (v) list.push({ key: key, value: v })
      return list
    }, [])
  }
  function newAttributes(info) {
    return ['order_source', 'ad_name', 'ad_set', 'last_click'].reduce(function (list, key) {
      var v = clip(info[key], 255)
      if (v) list.push({ key: key, value: v })
      return list
    }, [])
  }

  // Last resort without src/attribution.js: only what the current address says.
  function stateFromUrl(now) {
    var u = new URL(global.location.href), q = u.searchParams, a = {}, any = false
    ;['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].forEach(function (k) {
      var v = clip((q.get(k) || '').trim(), 150)
      if (v) { a[k] = v; any = true }
    })
    a.landing_page = clip(u.href, 500)
    var st = { a: a }
    var adId = clip((q.get('ad_id') || '').trim(), 40)
    if (any || adId || q.get('fbclid')) {
      st.l = { s: a.utm_source || '', m: a.utm_medium || '', c: a.utm_campaign || '', n: a.utm_content || '', e: clip(q.get('utm_term') || '', 80), i: adId, f: q.get('fbclid') ? 1 : '', t: now }
    }
    if ((/^(facebook|instagram|meta)$/.test(lower(a.utm_source)) && lower(a.utm_medium) === 'paid') || adId) {
      st.d = { n: a.utm_content || '', e: st.l.e, c: a.utm_campaign || '', i: adId, s: lower(a.utm_source), t: now }
    }
    return st
  }

  // The old endpoint, kept as a fallback only. Gives up after `ms` and never throws.
  function fromApi(fetcher, ms) {
    return new Promise(function (resolve) {
      var finished = false
      var ctl = typeof AbortController === 'function' ? new AbortController() : null
      var finish = function (value) {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (!value) { try { if (ctl) ctl.abort() } catch (e) {} }
        resolve(value)
      }
      var timer = setTimeout(function () { finish(null) }, ms)
      try {
        fetcher('/api/checkout-config', { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
          .then(function (res) { return res.ok ? res.json() : null })
          .then(function (data) {
            if (!data) return finish(null)
            var a = {}
            ;(data.attributes || []).forEach(function (x) { if (x && x.key) a[x.key] = x.value })
            var src = data.src || {}
            finish(Object.keys(a).length || src.l || src.d ? { a: Object.keys(a).length ? a : undefined, l: src.l, d: src.d } : null)
          })
          .catch(function () { finish(null) })
      } catch (e) { finish(null) }
    })
  }

  // What checkout needs: { attributes, note, label, via }. Looks in this order: the browser's own saved copies (cookie,
  // localStorage, sessionStorage, memory), the old endpoint (about 1 second at most), then the address of the current page.
  async function collect(o) {
    o = o || {}
    var now = o.now || Date.now(), st = null, via = 'none'
    try {
      var A = global.PilrAttr
      if (A) {
        var saved = A.load()
        if (saved && (saved.a || saved.l || saved.d)) { st = saved; via = saved.via || 'saved' }
      }
    } catch (e) { st = null }
    if (!st) {
      try {
        var fetcher = o.fetcher || (typeof global.fetch === 'function' ? global.fetch.bind(global) : null)
        var api = fetcher ? await fromApi(fetcher, o.timeout || 1000) : null
        if (api) { st = api; via = 'api' }
      } catch (e) { st = null }
    }
    if (!st) {
      try { st = global.PilrAttr ? global.PilrAttr.capture({ now: now }) : stateFromUrl(now); via = 'url' } catch (e) {
        try { st = stateFromUrl(now); via = 'url' } catch (e2) { st = null }
      }
    }
    try {
      var info = describe(st, now)
      var attributes = legacyAttributes(st && st.a).concat(newAttributes(info))
      var path = pathAttribute(st, now)
      if (path) attributes.push({ key: 'path', value: path })
      attributes.push({ key: 'attr_via', value: via })
      return { attributes: attributes, note: info.label + NOTE_END, label: info.label, via: via }
    } catch (e) {
      return { attributes: [], note: 'DIRECT / UNKNOWN' + NOTE_END, label: 'DIRECT / UNKNOWN', via: 'error' }
    }
  }

  global.PilrSource = { describe: describe, collect: collect, legacyAttributes: legacyAttributes, NOTE_END: NOTE_END }
})(typeof window !== 'undefined' ? window : globalThis)
