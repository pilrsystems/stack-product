// node scripts/test-order-source.mjs : the order source label, against a pretend browser. Nothing leaves this computer
// and no order is placed. It runs the SAME minified code vite.config.js puts inline in every page's <head>.
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'

const root = new URL('..', import.meta.url).pathname
const read = (p) => readFileSync(root + p, 'utf8')
const INLINE = transformSync(read('src/attribution.js'), { minify: true, target: 'es2018' }).code
const SOURCE = read('public/pilr-source.js'), PRICING = read('public/pilr-pricing.js'), STOREFRONT = read('public/pilr-storefront.js'), CART = read('public/pilr-cart.js')

const DAY = 864e5, T0 = Date.parse('2026-12-20T12:00:00Z')
const BASE = 'https://pilrsystems.com'
const AD = `${BASE}/full-stack?utm_source=facebook&utm_medium=paid&utm_campaign=CBO%20-%20Dec%2011&utm_content=VID-VSL-PRODUCTDEMO-09&utm_term=Broad%20US&fbclid=PAZXabc`
const BIO = `${BASE}/?utm_source=instagram_pilr&utm_medium=social&utm_campaign=bio&utm_content=link_in_bio&fbclid=PAZXbio`
const WELCOME = `${BASE}/full-stack?utm_source=klaviyo&utm_medium=email&utm_campaign=welcome_flow&utm_content=welcome_1_offer`
const NEWSLETTER = `${BASE}/?utm_source=klaviyo&utm_medium=email&utm_campaign=december_sale`
const SMS = `${BASE}/?utm_source=klaviyo&utm_medium=sms&utm_campaign=flash`

// ── a pretend browser: one profile (cookies, localStorage) opened on one page after another ─────────────
const profile = () => ({ cookies: new Map(), local: new Map(), now: T0 })
function open(p, { url, referrer = '', cookiesBlocked = false, storageBlocked = false, load = ['inline', 'source'], extra = {}, navType = 'navigate' }) {
  const u = new URL(url)
  const nav = { to: null }
  const win = {
    URL, URLSearchParams, AbortController, setTimeout, clearTimeout, console,
    __now: () => p.now,
    performance: { getEntriesByType: () => [{ type: navType }] },
    location: { href: u.href, protocol: u.protocol, hostname: u.hostname, pathname: u.pathname, search: u.search,
      get _() { return 0 }, },
    ...extra,
  }
  Object.defineProperty(win.location, 'href', { get: () => u.href, set: (v) => { nav.to = v }, configurable: true })
  win.window = win
  win.nav = nav
  win.document = {
    referrer,
    get cookie() {
      if (cookiesBlocked) return ''
      for (const [k, v] of p.cookies) if (v.expires <= p.now) p.cookies.delete(k)
      return [...p.cookies].map(([k, v]) => `${k}=${v.value}`).join('; ')
    },
    set cookie(text) {
      if (cookiesBlocked) return
      const parts = String(text).split(';').map((s) => s.trim())
      const eq = parts[0].indexOf('=')
      if (parts[0].length > 4096) return                                  // browsers silently drop a cookie over 4096 bytes
      const age = parts.find((s) => /^max-age=/i.test(s))
      p.cookies.set(parts[0].slice(0, eq), { value: parts[0].slice(eq + 1), expires: p.now + (age ? +age.split('=')[1] * 1000 : 1e15) })
    },
    querySelectorAll: () => [], querySelector: () => null, getElementById: () => null, addEventListener() {}, createElement: () => stub(),
    body: stub(), head: stub(), readyState: 'complete',
  }
  const storage = (map, blocked) => blocked ? null : { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)) }, removeItem: (k) => { map.delete(k) } }
  const session = new Map()
  for (const [name, map] of [['localStorage', p.local], ['sessionStorage', session]]) {
    const s = storage(map, storageBlocked)
    Object.defineProperty(win, name, { get() { if (!s) throw new Error('SecurityError: storage is blocked'); return s }, configurable: true })
  }
  win.addEventListener = () => {}; win.dispatchEvent = () => {}; win.CustomEvent = class {}
  vm.createContext(win)
  vm.runInContext('Date = class extends Date { static now() { return __now() } }', win)
  if (load.includes('inline')) vm.runInContext(INLINE, win)
  if (load.includes('source')) vm.runInContext(SOURCE, win)
  return win
}
function stub() {
  const f = function () {}
  return new Proxy(f, { get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : k === 'style' ? {} : k === 'dataset' ? {} : stub()), apply: () => stub(), set: () => true })
}

const noApi = () => Promise.reject(new Error('blocked'))
const find = (res, key) => (res.attributes.find((a) => a.key === key) || {}).value
async function checkout(win, fetcher = noApi) { return win.PilrSource.collect({ fetcher, now: win.__now() }) }
async function visit(p, url, opts = {}) { return open(p, { url, ...opts }) }
async function journey(urls, referrers = []) {
  const p = profile()
  let win
  for (const [i, url] of urls.entries()) { win = open(p, { url, referrer: referrers[i] || '' }); p.now += 5 * 60 * 1000 }
  p.now -= 5 * 60 * 1000
  return { p, win, res: await checkout(win) }
}

let passed = 0
const failures = []
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok  ' + name) } catch (err) { failures.push(name); console.log(' FAIL ' + name + '\n      ' + String(err.message).split('\n').join('\n      ')) }
}

console.log('inline script: ' + INLINE.length + ' bytes minified')

// ── 1. the label ─────────────────────────────────────────────────────────────
await test('ad only', async () => {
  const { res } = await journey([AD])
  assert.equal(res.note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  assert.equal(find(res, 'order_source'), 'META AD')
  assert.equal(find(res, 'ad_name'), 'VID-VSL-PRODUCTDEMO-09')
  assert.equal(find(res, 'ad_set'), 'Broad US')
  assert.equal(find(res, 'last_click'), 'facebook / paid / CBO - Dec 11')
  // the original attributes are still there, same names and rules as before
  assert.equal(find(res, 'utm_source'), 'facebook')
  assert.equal(find(res, 'utm_medium'), 'paid')
  assert.equal(find(res, 'utm_campaign'), 'CBO - Dec 11')
  assert.equal(find(res, 'utm_content'), 'VID-VSL-PRODUCTDEMO-09')
  assert.ok(find(res, 'landing_page').startsWith(BASE + '/full-stack?utm_source=facebook'))
})
await test('ad then Instagram bio link: still a Meta ad; the original utm attributes behave as before', async () => {
  const { res } = await journey([AD, BIO], ['', 'https://l.instagram.com/'])
  assert.equal(res.note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  assert.equal(find(res, 'last_click'), 'instagram_pilr / social / bio')
  assert.equal(find(res, 'utm_source'), 'instagram_pilr')          // as before: the newest utm_ values win
  assert.equal(find(res, 'ad_name'), 'VID-VSL-PRODUCTDEMO-09')
})
await test('ad then welcome email', async () => {
  const { res } = await journey([AD, WELCOME])
  assert.equal(res.note, 'META AD + WELCOME EMAIL: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  assert.equal(find(res, 'order_source'), 'META AD + WELCOME EMAIL')
})
await test('ad then other email, then text', async () => {
  assert.equal((await journey([AD, NEWSLETTER])).res.note, 'META AD + EMAIL: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  assert.equal((await journey([AD, SMS])).res.note, 'META AD + TEXT: VID-VSL-PRODUCTDEMO-09 | Pre-order')
})
await test('email only: welcome, other, text (utm_source matched without case)', async () => {
  assert.equal((await journey([WELCOME])).res.note, 'WELCOME EMAIL | Pre-order')
  assert.equal((await journey([NEWSLETTER])).res.note, 'EMAIL | Pre-order')
  assert.equal((await journey([SMS])).res.note, 'TEXT | Pre-order')
  assert.equal((await journey([WELCOME.replace('=klaviyo', '=Klaviyo').replace('=welcome_flow', '=Welcome_Flow')])).res.note, 'WELCOME EMAIL | Pre-order')
  assert.equal((await journey([`${BASE}/?utm_source=SMS`])).res.note, 'TEXT | Pre-order')
})
await test('bio links, organic and other', async () => {
  assert.equal((await journey([BIO])).res.note, 'INSTAGRAM BIO | Pre-order')
  assert.equal((await journey([BIO.replace('instagram_pilr', 'tiktok_pilr')])).res.note, 'TIKTOK BIO | Pre-order')
  assert.equal((await journey([`${BASE}/`], ['https://www.google.com/'])).res.note, 'ORGANIC: Google | Pre-order')
  assert.equal((await journey([`${BASE}/?utm_source=google&utm_medium=organic`])).res.note, 'ORGANIC: Google | Pre-order')
  assert.equal((await journey([`${BASE}/?utm_source=newsletterx&utm_medium=partner`])).res.note, 'OTHER: newsletterx | Pre-order')
})
await test('fbclid only is NOT an ad', async () => {
  const withRef = await journey([`${BASE}/full-stack?fbclid=PAZXorganic`], ['https://l.instagram.com/'])
  assert.equal(withRef.res.note, 'ORGANIC: Instagram | Pre-order')
  assert.equal(find(withRef.res, 'ad_name'), undefined)
  const noRef = await journey([`${BASE}/full-stack?fbclid=PAZXorganic`])
  assert.ok(noRef.res.note.startsWith('ORGANIC: '), noRef.res.note)
  assert.ok(!noRef.res.note.startsWith('META AD'))
  assert.equal(noRef.win.PilrAttr.load().d, undefined)
  // facebook source but not paid, no ad id: not an ad
  assert.ok(!(await journey([`${BASE}/?utm_source=facebook&utm_medium=social&utm_content=post`])).res.note.startsWith('META AD'))
})
await test('what counts as a Meta ad: source + paid, or an ad_id', async () => {
  for (const s of ['facebook', 'Instagram', 'META']) assert.ok((await journey([`${BASE}/?utm_source=${s}&utm_medium=paid&utm_content=x`])).res.note.startsWith('META AD: x'), s)
  assert.ok(!(await journey([`${BASE}/?utm_source=tiktok&utm_medium=paid&utm_content=x`])).res.note.startsWith('META AD'))
  const byId = await journey([`${BASE}/?ad_id=12345&utm_source=other`])
  assert.equal(byId.res.note, 'META AD: 12345 | Pre-order')
  assert.equal(find(byId.res, 'ad_name'), undefined)                    // no name: left out, not empty
})
await test('direct / unknown still sends the original attributes', async () => {
  const { res } = await journey([`${BASE}/cart`])
  assert.equal(res.note, 'DIRECT / UNKNOWN | Pre-order')
  assert.equal(find(res, 'order_source'), 'DIRECT / UNKNOWN')
  assert.equal(find(res, 'landing_page'), BASE + '/cart')
  for (const k of ['ad_name', 'ad_set', 'last_click', 'utm_source']) assert.equal(find(res, k), undefined, k + ' should be left out')
  assert.ok(res.attributes.every((a) => a.value !== ''))
})
await test('a direct visit or our own pages do not replace anything', async () => {
  const p = profile()
  open(p, { url: AD }); p.now += 3600e3
  open(p, { url: `${BASE}/cart`, referrer: `${BASE}/full-stack` }); p.now += 3600e3
  open(p, { url: 'https://pilrsystems.com/', referrer: 'https://checkout.pilrsystems.com/' })
  const res = await checkout(open(p, { url: `${BASE}/`, referrer: '' }))
  assert.equal(res.note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  assert.equal(find(res, 'last_click'), 'facebook / paid / CBO - Dec 11')
})
await test('a newer Meta ad replaces the older one; email, bio and direct never do', async () => {
  const AD2 = AD.replace('VID-VSL-PRODUCTDEMO-09', 'IMG-OTHER-01').replace('Broad%20US', 'Lookalike')
  const { res } = await journey([AD, BIO, WELCOME, AD2, BIO])
  assert.equal(find(res, 'ad_name'), 'IMG-OTHER-01')
  assert.equal(find(res, 'ad_set'), 'Lookalike')
  assert.equal(res.note, 'META AD: IMG-OTHER-01 | Pre-order')
})

// ── 2. the 7 days ─────────────────────────────────────────────────────────────
await test('ad older than 7 days is not a Meta ad; just under 7 days still is', async () => {
  for (const [days, expected] of [[6.9, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order'], [7.1, 'INSTAGRAM BIO | Pre-order']]) {
    const p = profile()
    open(p, { url: AD }); p.now += days * DAY
    const win = open(p, { url: BIO, referrer: 'https://l.instagram.com/' })
    assert.equal((await checkout(win)).note, expected, days + ' days')
  }
  // and when nothing newer came: it is an EARLIER Meta ad, never a current one
  const p = profile(); open(p, { url: AD }); p.now += 8 * DAY
  const res = await checkout(open(p, { url: `${BASE}/cart` }))
  assert.ok(!res.note.startsWith('META AD'), res.note)
  assert.equal(res.note, 'EARLIER META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
})

// ── 2b. earlier Meta ads, and visitors from before this version ─────────────────────
await test('EARLIER META AD: ad older than 7 days, nothing newer', async () => {
  const p = profile(); open(p, { url: AD }); p.now += 9 * DAY
  const res = await checkout(open(p, { url: `${BASE}/cart` }))
  assert.equal(res.note, 'EARLIER META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  assert.equal(find(res, 'order_source'), 'EARLIER META AD')
  assert.equal(find(res, 'ad_name'), 'VID-VSL-PRODUCTDEMO-09')
  assert.equal(find(res, 'ad_set'), 'Broad US')
  assert.equal(find(res, 'last_click'), 'facebook / paid / CBO - Dec 11')
  // an ad_id-only click works the same
  const q = profile(); open(q, { url: `${BASE}/?ad_id=555&utm_content=IDAD` }); q.now += 9 * DAY
  assert.equal((await checkout(open(q, { url: `${BASE}/` }))).note, 'EARLIER META AD: IDAD | Pre-order')
})
await test('EARLIER META AD: a newer email, bio or other click takes priority', async () => {
  for (const [url, ref, expected] of [[WELCOME, '', 'WELCOME EMAIL'], [NEWSLETTER, '', 'EMAIL'], [SMS, '', 'TEXT'], [BIO, 'https://l.instagram.com/', 'INSTAGRAM BIO'],
    [`${BASE}/`, 'https://www.google.com/', 'ORGANIC: Google'], [`${BASE}/?utm_source=partnerx&utm_medium=link`, '', 'OTHER: partnerx']]) {
    const p = profile(); open(p, { url: AD }); p.now += 9 * DAY
    const res = await checkout(open(p, { url, referrer: ref }))
    assert.equal(res.note, expected + ' | Pre-order', expected)
    assert.equal(find(res, 'ad_name'), undefined, expected + ' should not carry the old ad name')
  }
  // a NEW Meta ad click is a current ad again
  const p = profile(); open(p, { url: AD }); p.now += 9 * DAY
  assert.ok((await checkout(open(p, { url: AD.replace('VID-VSL-PRODUCTDEMO-09', 'NEW-AD') }))).note.startsWith('META AD: NEW-AD'))
})
await test('before-launch visitors: an old cookie with utm_ values and no saved last click or ad', async () => {
  const plant = (p, o) => p.cookies.set('pilr_attribution', { value: encodeURIComponent(JSON.stringify(o)), expires: 1e15 })
  const oldMeta = { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'CBO - Dec 11', utm_content: 'OLD-AD-NAME', referrer: '', landing_page: BASE + '/full-stack?x=1' }
  // old Meta cookie, then a direct visit: not DIRECT / UNKNOWN, and not a current ad
  const p = profile(); plant(p, oldMeta)
  const before = p.cookies.get('pilr_attribution').value
  const win = open(p, { url: `${BASE}/cart` })
  const res = await checkout(win)
  assert.equal(res.note, 'EARLIER META AD: OLD-AD-NAME | Pre-order')
  assert.equal(find(res, 'order_source'), 'EARLIER META AD')
  assert.equal(find(res, 'ad_name'), 'OLD-AD-NAME')
  assert.equal(find(res, 'last_click'), 'facebook / paid / CBO - Dec 11')
  assert.equal(find(res, 'utm_source'), 'facebook')                        // the original attributes are unchanged
  // nothing invented: no click time, no ad, nothing written back, nothing sent to Klaviyo
  const saved = win.PilrAttr.load()
  assert.equal(saved.l, undefined); assert.equal(saved.d, undefined)
  assert.equal(p.cookies.get('pilr_attribution').value, before, 'the old cookie is left alone')
  assert.ok(!p.cookies.has('pilr_src'))
  assert.equal(JSON.stringify(win.PilrAttr.klaviyoProps()), '{}')
  // even many days later it is never "within 7 days"
  p.now += 2 * DAY
  assert.ok(!(await checkout(open(p, { url: `${BASE}/` }))).note.startsWith('META AD'))
  // a real new click replaces it
  assert.equal((await checkout(open(p, { url: BIO, referrer: 'https://l.instagram.com/' }))).note, 'INSTAGRAM BIO | Pre-order')
})
await test('before-launch visitors: old Klaviyo cookie, then a direct visit', async () => {
  const plant = (p, o) => p.cookies.set('pilr_attribution', { value: encodeURIComponent(JSON.stringify(o)), expires: 1e15 })
  const cases = [
    [{ utm_source: 'klaviyo', utm_medium: 'email', utm_campaign: 'welcome_flow', utm_content: 'welcome_1_offer' }, 'WELCOME EMAIL'],
    [{ utm_source: 'klaviyo', utm_medium: 'email', utm_campaign: 'december_sale' }, 'EMAIL'],
    [{ utm_source: 'klaviyo', utm_medium: 'sms', utm_campaign: 'flash' }, 'TEXT'],
    [{ utm_source: 'instagram_pilr', utm_medium: 'social', utm_campaign: 'bio', utm_content: 'link_in_bio' }, 'INSTAGRAM BIO'],
    [{ utm_source: 'google', utm_medium: 'organic' }, 'ORGANIC: Google'],
    [{ referrer: 'https://www.google.com/', landing_page: BASE + '/' }, 'ORGANIC: Google'],
    [{ landing_page: BASE + '/faq', referrer: '' }, 'DIRECT / UNKNOWN'],       // an old cookie with no source really is direct
  ]
  for (const [cookie, expected] of cases) {
    const p = profile(); plant(p, { referrer: '', landing_page: BASE + '/', ...cookie })
    const res = await checkout(open(p, { url: `${BASE}/cart` }))
    assert.equal(res.note, expected + ' | Pre-order', JSON.stringify(cookie))
  }
  // the fallback endpoint carries an old cookie too
  const win = open(profile(), { url: `${BASE}/cart`, load: ['source'] })
  const res = await checkout(win, async () => ({ ok: true, json: async () => ({ attributes: [{ key: 'utm_source', value: 'klaviyo' }, { key: 'utm_medium', value: 'email' }, { key: 'utm_campaign', value: 'welcome_flow' }], src: {} }) }))
  assert.equal(res.note, 'WELCOME EMAIL | Pre-order')
})

// ── 3. nothing saved, or storage blocked ────────────────────────────────────────
await test('missing cookie: the localStorage copy is used, then the page URL', async () => {
  const p = profile()
  open(p, { url: AD })
  const win = open(p, { url: `${BASE}/cart` })
  p.cookies.clear()                                                    // the cookie vanishes between the page load and checkout
  const res = await checkout(win)
  assert.equal(res.note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  assert.equal(res.via, 'local')
  // a new page after the cookie vanished puts it back from the localStorage copy
  const later = open(p, { url: `${BASE}/faq` })
  assert.ok(p.cookies.has('pilr_attribution'), 'the cookie is put back')
  assert.ok((await checkout(later)).note.startsWith('META AD'))
  // nothing saved anywhere and the saving script did not run: the current address is used
  const bare = profile()
  const w2 = open(bare, { url: AD, load: ['source'] })
  const r2 = await checkout(w2)
  assert.equal(r2.via, 'url')
  assert.equal(r2.note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  assert.ok(find(r2, 'landing_page').startsWith(BASE + '/full-stack'))
})
await test('cookies AND storage blocked (in-app browser): the same page still remembers', async () => {
  const p = profile()
  const win = open(p, { url: AD, cookiesBlocked: true, storageBlocked: true })
  const res = await checkout(win)
  assert.equal(res.via, 'memory')
  assert.equal(res.note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  assert.ok(find(res, 'landing_page').includes('utm_source=facebook'))
})
await test('cookies blocked, localStorage works: it carries across pages', async () => {
  const p = profile()
  open(p, { url: AD, cookiesBlocked: true })
  const res = await checkout(open(p, { url: `${BASE}/cart`, cookiesBlocked: true }))
  assert.equal(res.via, 'local')
  assert.equal(res.note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
})
await test('a huge landing URL cannot make the browser drop the cookie', async () => {
  const long = `${BASE}/full-stack?utm_source=facebook&utm_medium=paid&utm_campaign=${'%C3%A9'.repeat(60)}&utm_content=${'%F0%9F%94%A5'.repeat(30)}&x=${'%20'.repeat(400)}&fbclid=${'a'.repeat(300)}`
  const p = profile()
  open(p, { url: long, referrer: 'https://l.facebook.com/l.php?u=' + 'z'.repeat(480) })
  assert.ok(p.cookies.has('pilr_attribution'), 'legacy cookie was written')
  assert.ok(p.cookies.has('pilr_src'), 'source cookie was written')
  assert.ok(p.cookies.get('pilr_attribution').value.length <= 3100)
  assert.ok(String((await checkout(open(p, { url: `${BASE}/cart` }))).note).startsWith('META AD'))
})

// ── 4. the old endpoint: a fallback with a short timeout ───────────────────────────
await test('blocked, failing or slow endpoint never holds checkout up', async () => {
  const cases = {
    rejects: () => Promise.reject(new Error('blocked by an extension')),
    throws: () => { throw new Error('sync') },
    http500: () => Promise.resolve({ ok: false, json: async () => ({}) }),
    badJson: () => Promise.resolve({ ok: true, json: () => Promise.reject(new Error('not json')) }),
    hangs: () => new Promise(() => {}),
  }
  for (const [name, fetcher] of Object.entries(cases)) {
    const win = open(profile(), { url: `${BASE}/full-stack`, load: ['source'] })   // saving script missing, so the endpoint is asked
    const started = Date.now()
    const res = await checkout(win, fetcher)
    const took = Date.now() - started
    assert.ok(took < 1500, `${name} took ${took} ms`)
    assert.equal(res.via, 'url', name)
    assert.equal(res.note, 'DIRECT / UNKNOWN | Pre-order', name)
  }
})
await test('the endpoint is used (and works) when the browser has nothing', async () => {
  const win = open(profile(), { url: `${BASE}/cart`, load: ['source'] })
  const answer = { attributes: [{ key: 'utm_source', value: 'klaviyo' }, { key: 'utm_medium', value: 'email' }, { key: 'utm_campaign', value: 'welcome_flow' }, { key: 'landing_page', value: BASE + '/' }],
    src: { l: { s: 'klaviyo', m: 'email', c: 'welcome_flow', t: T0 }, d: { n: 'AD-FROM-COOKIE', t: T0 } } }
  const res = await checkout(win, async () => ({ ok: true, json: async () => answer }))
  assert.equal(res.via, 'api')
  assert.equal(res.note, 'META AD + WELCOME EMAIL: AD-FROM-COOKIE | Pre-order')
  assert.equal(find(res, 'utm_source'), 'klaviyo')
})

// ── 5. email links bring the ad back in a new browser ──────────────────────────────
const restoreUrl = (props, base = WELCOME) => base + Object.entries(props).map(([k, v]) => '&' + k + '=' + encodeURIComponent(v)).join('')
await test('restoring the ad from an email link in a new browser', async () => {
  const before = profile()
  open(before, { url: AD })
  before.now += 2 * DAY
  const props = open(before, { url: `${BASE}/` }).PilrAttr.klaviyoProps()
  assert.deepEqual(Object.keys(props).sort(), ['pilr_ad', 'pilr_ad_id', 'pilr_ad_time', 'pilr_adset'].filter((k) => props[k]).sort())
  assert.equal(props.pilr_ad, 'VID-VSL-PRODUCTDEMO-09')
  assert.equal(props.pilr_adset, 'Broad US')
  assert.equal(props.pilr_ad_time, new Date(T0).toISOString())
  // a different phone: nothing saved at all. The welcome email link carries the ad.
  const other = profile(); other.now = before.now + 3600e3
  const win = open(other, { url: restoreUrl(props) })
  const res = await checkout(win)
  assert.equal(res.note, 'META AD + WELCOME EMAIL: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  assert.equal(find(res, 'ad_set'), 'Broad US')
  assert.equal(win.PilrAttr.klaviyoProps().pilr_ad_time, new Date(T0).toISOString(), 'the original click time is kept')
})
await test('a restored ad still ends 7 days after the ORIGINAL click', async () => {
  const p = profile(); p.now = T0 + 6 * DAY
  open(p, { url: restoreUrl({ pilr_ad: 'OLD-AD', pilr_ad_time: new Date(T0).toISOString() }) })
  p.now = T0 + 6.9 * DAY
  assert.ok((await checkout(open(p, { url: `${BASE}/cart` }))).note.startsWith('META AD + WELCOME EMAIL: OLD-AD'))
  p.now = T0 + 7.1 * DAY
  assert.ok(!(await checkout(open(p, { url: `${BASE}/cart` }))).note.startsWith('META AD'))
})
await test('restore: older than 7 days, no time, future time, or an older ad than the saved one are ignored', async () => {
  const t = (ms) => new Date(ms).toISOString()
  const expired = await journey([restoreUrl({ pilr_ad: 'X', pilr_ad_time: t(T0 - 8 * DAY) })])
  assert.equal(expired.res.note, 'WELCOME EMAIL | Pre-order')
  const noTime = await journey([restoreUrl({ pilr_ad: 'X' })])
  assert.equal(noTime.res.note, 'WELCOME EMAIL | Pre-order')
  const future = await journey([restoreUrl({ pilr_ad: 'X', pilr_ad_time: t(T0 + 3 * DAY) })])
  assert.equal(future.res.note, 'WELCOME EMAIL | Pre-order')
  // a real newer ad click wins over an email link that carries an older one
  const p = profile(); p.now = T0 + 3 * DAY
  open(p, { url: AD })
  p.now += 3600e3
  const res = await checkout(open(p, { url: restoreUrl({ pilr_ad: 'OLDER', pilr_ad_time: t(T0) }) }))
  assert.equal(res.note, 'META AD + WELCOME EMAIL: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  // and a restored ad that is newer than the saved one does replace it
  const p2 = profile(); open(p2, { url: AD }); p2.now += 2 * DAY
  const res2 = await checkout(open(p2, { url: restoreUrl({ pilr_ad: 'NEWER', pilr_ad_time: t(p2.now - 3600e3) }) }))
  assert.ok(res2.note.includes('NEWER'), res2.note)
})
await test('restore parameters are untrusted text: HTML stripped, length limited, blanks ignored', async () => {
  const time = new Date(T0 - DAY).toISOString()
  const evil = await journey([restoreUrl({ pilr_ad: '<img src=x onerror=alert(1)>Nice<script>bad()</script>', pilr_adset: '<b>Set</b>', pilr_ad_id: '1'.repeat(200), pilr_ad_time: time })])
  const d = evil.win.PilrAttr.load().d
  assert.ok(!/[<>]/.test(d.n + d.e + d.i), JSON.stringify(d))
  assert.ok(d.n.startsWith('Nice'))
  assert.equal(d.e, 'Set')
  assert.ok(d.i.length <= 40)
  assert.ok(d.n.length <= 100)
  const longName = await journey([restoreUrl({ pilr_ad: 'A'.repeat(500), pilr_ad_time: time })])
  assert.ok(longName.win.PilrAttr.load().d.n.length <= 100)
  for (const blank of [{ pilr_ad: '', pilr_adset: '', pilr_ad_id: '', pilr_ad_time: time }, { pilr_ad: '   ', pilr_ad_time: time }, { pilr_ad: '<br>', pilr_ad_time: time }]) {
    assert.equal((await journey([restoreUrl(blank)])).res.note, 'WELCOME EMAIL | Pre-order')
  }
})

// ── 5b. the visit path ────────────────────────────────────────────────────────────
const pathOf = (res) => find(res, 'path')
// steps: [{ url, ref, nav, gap }] one page after another in one browser; gap = days since the step before
async function trip(steps, p = profile()) {
  let win
  for (const x of steps) {
    p.now += (x.gap == null ? 0.01 : x.gap) * DAY
    win = open(p, { url: x.url, referrer: x.ref || '', navType: x.nav || 'navigate', cookiesBlocked: x.cookiesBlocked, storageBlocked: x.storageBlocked })
  }
  return { p, win, res: await checkout(win) }
}
const IG = 'https://l.instagram.com/'
const ORGANIC_IG = `${BASE}/full-stack?fbclid=PAZXorganic`
const adProps = async () => { const a = profile(); open(a, { url: AD }); a.now += DAY; return open(a, { url: `${BASE}/` }).PilrAttr.klaviyoProps() }

await test('path: organic > ad > welcome email, all in one browser', async () => {
  const { res } = await trip([{ url: ORGANIC_IG, ref: IG }, { url: AD, ref: IG }, { url: WELCOME }])
  assert.equal(pathOf(res), 'ORGANIC: Instagram > META AD > WELCOME EMAIL')
  assert.equal(res.note, 'META AD + WELCOME EMAIL: VID-VSL-PRODUCTDEMO-09 | Pre-order')   // the note is exactly as before
})
await test('path: ad > welcome email in a new browser (the email brings the ad back, before the email)', async () => {
  const props = await adProps()
  const other = profile(); other.now = T0 + 2 * DAY
  const { res, win } = await trip([{ url: restoreUrl(props) }], other)
  assert.equal(pathOf(res), 'META AD > WELCOME EMAIL')
  assert.equal(win.PilrAttr.path()[0].t, T0, 'the ad step keeps the ORIGINAL click time')
  // the same email link again in that browser does not add the ad twice
  const again = await trip([{ url: restoreUrl(props), gap: 0.5 }], other)
  assert.equal(pathOf(again.res), 'META AD > WELCOME EMAIL')
  assert.equal(again.win.PilrAttr.path().length, 2, 'two steps, not four')
})
await test('path: the browser already has that ad click, so the email link does not add it again', async () => {
  const props = await adProps()
  const p = profile()
  const { res } = await trip([{ url: AD }, { url: restoreUrl(props), gap: 0.2 }], p)
  assert.equal(pathOf(res), 'META AD > WELCOME EMAIL')
  assert.equal((await trip([{ url: restoreUrl(props), gap: 0.1 }], p)).win.PilrAttr.path().length, 2)
  // an ad older than 7 days in an email link is not restored at all
  const old = profile(); old.now = T0 + 8 * DAY
  assert.equal(pathOf((await trip([{ url: restoreUrl(props) }], old)).res), 'WELCOME EMAIL')
})
await test('path: welcome email > ad', async () => {
  assert.equal(pathOf((await trip([{ url: WELCOME }, { url: AD, ref: IG }])).res), 'WELCOME EMAIL > META AD')
})
await test('path: ad > bio > ad keeps the ad twice because something happened in between', async () => {
  const { res } = await trip([{ url: AD, ref: IG }, { url: BIO, ref: IG }, { url: AD.replace('VID-VSL-PRODUCTDEMO-09', 'OTHER-AD'), ref: IG }])
  assert.equal(pathOf(res), 'META AD > INSTAGRAM BIO > META AD')
})
await test('path: the same ad clicked twice (and two different ads in a row) show once', async () => {
  assert.equal(pathOf((await trip([{ url: AD, ref: IG }, { url: AD, ref: IG, gap: 2 }])).res), 'META AD')
  const two = await trip([{ url: AD, ref: IG }, { url: AD.replace('VID-VSL-PRODUCTDEMO-09', 'AD-2'), ref: IG }, { url: AD.replace('VID-VSL-PRODUCTDEMO-09', 'AD-3'), ref: IG }])
  assert.equal(pathOf(two.res), 'META AD')
})
await test('path: our own pages, refresh and the back button add nothing, even with utm_ values in the URL', async () => {
  const BIO_PAGE = `${BASE}/shop?utm_source=instagram_pilr&utm_medium=social&utm_campaign=bio&utm_content=link_in_bio`
  const { res, win } = await trip([
    { url: AD, ref: IG },                                                                  // the real arrival
    { url: AD, ref: IG, nav: 'reload' },                                                   // refresh: the referrer is still the original one
    { url: AD, ref: IG, nav: 'back_forward' },                                             // back button
    { url: AD.replace('/full-stack', '/shop'), ref: `${BASE}/full-stack` },               // moving to another page of ours, URL still has UTMs
    { url: AD.replace('/full-stack', '/cart'), ref: `${BASE}/shop` },
    { url: BIO_PAGE, ref: `${BASE}/shop` },                                                // own referrer, other UTMs: not an arrival either
    { url: BIO_PAGE, ref: IG, nav: 'reload' },
    { url: BIO_PAGE, ref: IG, nav: 'back_forward' },
  ])
  assert.equal(pathOf(res), 'META AD')
  assert.equal(win.PilrAttr.path().length, 1)
})
await test('path: coming back from checkout is not an arrival', async () => {
  const { res, win } = await trip([{ url: AD, ref: IG }, { url: `${BASE}/cart?utm_source=klaviyo&utm_medium=email&utm_campaign=welcome_flow`, ref: 'https://checkout.pilrsystems.com/checkouts/cn/x/en-us' }, { url: `${BASE}/cart`, ref: 'https://checkout.pilrsystems.com/' }])
  assert.equal(pathOf(res), 'META AD')
  assert.equal(win.PilrAttr.path().length, 1)
})
await test('path: direct only is DIRECT / UNKNOWN; direct visits in between are skipped', async () => {
  assert.equal(pathOf((await trip([{ url: `${BASE}/` }, { url: `${BASE}/cart`, ref: `${BASE}/` }])).res), 'DIRECT / UNKNOWN')
  assert.equal(pathOf((await trip([{ url: AD, ref: IG }, { url: `${BASE}/`, gap: 1 }, { url: `${BASE}/faq`, gap: 1 }, { url: WELCOME, gap: 1 }])).res), 'META AD > WELCOME EMAIL')
})
await test('path: existing visitors with saved data start from the saved ad and last click, in time order', async () => {
  const plantSrc = (p, src, a) => {
    p.cookies.set('pilr_src', { value: encodeURIComponent(JSON.stringify(src)), expires: 1e15 })
    p.cookies.set('pilr_attribution', { value: encodeURIComponent(JSON.stringify(a || { referrer: '', landing_page: BASE + '/' })), expires: 1e15 })
  }
  // a recent ad, then a bio click
  const p = profile(); p.now = T0 + DAY
  plantSrc(p, { d: { n: 'AD-1', t: T0 }, l: { s: 'instagram_pilr', m: 'social', c: 'bio', n: 'link_in_bio', t: T0 + 3600e3 } })
  assert.equal(pathOf((await trip([{ url: `${BASE}/cart`, gap: 0.01 }], p)).res), 'META AD > INSTAGRAM BIO')
  // the ad is older than 7 days: EARLIER META AD, from the saved time
  const q = profile(); q.now = T0 + 9 * DAY
  plantSrc(q, { d: { n: 'AD-1', t: T0 }, l: { s: 'klaviyo', m: 'email', c: 'welcome_flow', t: T0 + 3600e3 } })
  assert.equal(pathOf((await trip([{ url: `${BASE}/cart`, gap: 0.01 }], q)).res), 'EARLIER META AD > WELCOME EMAIL')
  // the ad visit was also the last click: one step, not two
  const r = profile(); r.now = T0 + DAY
  plantSrc(r, { d: { n: 'AD-1', t: T0 }, l: { s: 'facebook', m: 'paid', n: 'AD-1', t: T0 } })
  assert.equal(pathOf((await trip([{ url: `${BASE}/cart`, gap: 0.01 }], r)).res), 'META AD')
  // a new arrival after the seed is added after it
  const t = profile(); t.now = T0 + 9 * DAY
  plantSrc(t, { d: { n: 'AD-1', t: T0 }, l: { s: 'facebook', m: 'paid', n: 'AD-1', t: T0 } })
  const withNew = await trip([{ url: WELCOME, gap: 0.01 }], t)
  assert.equal(pathOf(withNew.res), 'EARLIER META AD > WELCOME EMAIL')
  assert.equal(withNew.res.note, 'WELCOME EMAIL | Pre-order')                // the note is unchanged
})
await test('path: visitors with only the OLD cookie: no time is invented', async () => {
  const plant = (p, o) => p.cookies.set('pilr_attribution', { value: encodeURIComponent(JSON.stringify(o)), expires: 1e15 })
  const p = profile(); plant(p, { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'C', utm_content: 'OLD-AD', referrer: '', landing_page: BASE + '/' })
  const direct = await trip([{ url: `${BASE}/cart` }], p)
  assert.equal(pathOf(direct.res), 'EARLIER META AD')
  assert.equal(direct.res.note, 'EARLIER META AD: OLD-AD | Pre-order')
  const steps = direct.win.PilrAttr.seed(direct.win.PilrAttr.load())
  assert.equal(steps.length, 1); assert.equal(steps[0].t, undefined, 'no click time was made up')
  assert.equal(JSON.stringify(direct.win.PilrAttr.klaviyoProps()), '{}')
  // a later arrival adds after it, and the old step keeps no time
  const later = await trip([{ url: WELCOME, gap: 1 }], p)
  assert.equal(pathOf(later.res), 'EARLIER META AD > WELCOME EMAIL')
  assert.equal(later.win.PilrAttr.path()[0].t, undefined)
  // an old Klaviyo-only cookie
  const k = profile(); plant(k, { utm_source: 'klaviyo', utm_medium: 'email', utm_campaign: 'welcome_flow', referrer: '', landing_page: BASE + '/' })
  assert.equal(pathOf((await trip([{ url: `${BASE}/cart` }], k)).res), 'WELCOME EMAIL')
  // an old cookie with no source at all
  const n = profile(); plant(n, { referrer: '', landing_page: BASE + '/faq' })
  assert.equal(pathOf((await trip([{ url: `${BASE}/cart` }], n)).res), 'DIRECT / UNKNOWN')
})
await test('path: more than 8 steps keeps the first and the latest 7; the attribute stays under 255 characters', async () => {
  const urls = Array.from({ length: 12 }, (_, i) => ({ url: `${BASE}/?utm_source=partner${i + 1}&utm_medium=link`, gap: 0.5 }))
  const { res, win } = await trip(urls)
  const steps = win.PilrAttr.path()
  assert.equal(steps.length, 8)
  assert.equal(steps[0].s, 'partner1'); assert.equal(steps[1].s, 'partner6'); assert.equal(steps[7].s, 'partner12')
  assert.equal(pathOf(res), 'OTHER: partner1 > OTHER: partner6 > OTHER: partner7 > OTHER: partner8 > OTHER: partner9 > OTHER: partner10 > OTHER: partner11 > OTHER: partner12')
  // long source names: too long to show all, so the middle goes and the first and latest stay
  const long = Array.from({ length: 9 }, (_, i) => ({ url: `${BASE}/?utm_source=${String.fromCharCode(97 + i).repeat(45)}&utm_medium=link`, gap: 0.5 }))
  const big = await trip(long)
  const text = pathOf(big.res)
  assert.ok(text.length <= 255, 'length ' + text.length)
  assert.ok(text.startsWith('OTHER: ' + 'a'.repeat(40)) && text.endsWith('i'.repeat(40)), text)
  assert.ok(big.p.cookies.get('pilr_path').value.length <= 1900)
  assert.ok(text.split(' > ').length >= 2)
})
await test('path: steps older than 30 days fall off', async () => {
  const { res } = await trip([{ url: `${BASE}/?utm_source=old1&utm_medium=link` }, { url: WELCOME, gap: 31 }])
  assert.equal(pathOf(res), 'WELCOME EMAIL')
})
await test('path: it uses the same names as the note (one set of rules)', async () => {
  for (const [url, ref] of [[BIO, IG], [WELCOME, ''], [NEWSLETTER, ''], [SMS, ''], [`${BASE}/`, 'https://www.google.com/'], [`${BASE}/?utm_source=partnerx&utm_medium=link`, ''], [ORGANIC_IG, IG], [`${BASE}/?fbclid=zzz`, ''], [BIO.replace('instagram_pilr', 'tiktok_pilr'), '']]) {
    const { res } = await trip([{ url, ref }])
    assert.equal(pathOf(res) + ' | Pre-order', res.note, url)
  }
  const { res } = await trip([{ url: AD, ref: IG }])
  assert.equal(pathOf(res), 'META AD')
  assert.equal(find(res, 'order_source'), 'META AD')
})
await test('path: cookies blocked, storage blocked, and broken saved data', async () => {
  // cookies blocked: localStorage carries it
  const a = profile()
  const viaLocal = await trip([{ url: AD, ref: IG, cookiesBlocked: true }, { url: WELCOME, cookiesBlocked: true }], a)
  assert.equal(pathOf(viaLocal.res), 'META AD > WELCOME EMAIL'); assert.ok(!a.cookies.has('pilr_path'))
  // everything blocked: this page remembers its own arrival
  const b = await trip([{ url: AD, ref: IG, cookiesBlocked: true, storageBlocked: true }])
  assert.equal(pathOf(b.res), 'META AD')
  // broken saved data: nothing throws and the path starts again
  const c = profile()
  c.cookies.set('pilr_path', { value: '%7Bnot-json', expires: 1e15 }); c.local.set('pilr_path', '}{ definitely broken')
  c.cookies.set('pilr_attribution', { value: '%E0%A4%A', expires: 1e15 }); c.local.set('pilr_attr', 'garbage')
  const fixed = await trip([{ url: WELCOME }], c)
  assert.equal(pathOf(fixed.res), 'WELCOME EMAIL')
  assert.equal(fixed.res.note, 'WELCOME EMAIL | Pre-order')
  // valid JSON, wrong shapes, hostile text
  const d = profile()
  d.cookies.set('pilr_path', { value: encodeURIComponent(JSON.stringify({ s: ['x', 5, null, { s: '<img src=x onerror=1> > fake > step', t: 'now' }, { s: 'x'.repeat(5000), m: ['a'] }], u: 'soon' })), expires: 1e15 })
  const hostile = await trip([{ url: `${BASE}/cart` }], d)
  const text = pathOf(hostile.res)
  assert.ok(text.length <= 255 && !/[<]/.test(text) && text.split(' > ').every((x) => x.length <= 60), text)
  assert.ok(!text.includes('fake > step'), 'a ">" inside a value cannot fake extra steps: ' + text)
  // untrusted URL values cannot add steps or HTML either
  const evil = await trip([{ url: `${BASE}/?utm_source=${encodeURIComponent('a > <b>b</b> > c')}&utm_medium=link` }])
  assert.ok(!/[<]/.test(pathOf(evil.res)) && pathOf(evil.res).split(' > ').length === 1, pathOf(evil.res))
})
await test('path: it is stored apart from the other cookies and cannot break them', async () => {
  const p = profile()
  const urls = Array.from({ length: 12 }, (_, i) => ({ url: `${BASE}/?utm_source=${'z'.repeat(40) + i}&utm_medium=link&utm_campaign=${'c'.repeat(150)}`, gap: 0.5 }))
  await trip(urls, p)
  for (const name of ['pilr_attribution', 'pilr_src', 'pilr_path']) assert.ok(p.cookies.has(name), name + ' is saved')
  assert.ok(p.cookies.get('pilr_path').value.length <= 1900, 'path cookie ' + p.cookies.get('pilr_path').value.length)
  assert.ok(p.local.has('pilr_path') && p.local.has('pilr_attr'))
  // the path cookie failing to save leaves the others alone
  const q = profile()
  const win = open(q, { url: AD, load: [] })
  const real = Object.getOwnPropertyDescriptor(win.document, 'cookie')
  Object.defineProperty(win.document, 'cookie', { get: real.get, set(v) { if (String(v).startsWith('pilr_path')) throw new Error('quota'); real.set.call(win.document, v) }, configurable: true })
  vm.runInContext(INLINE, win); vm.runInContext(SOURCE, win)
  assert.ok(q.cookies.has('pilr_attribution') && q.cookies.has('pilr_src'))
  assert.equal((await checkout(win)).note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
})
await test('path: if the path code fails, the note and every other attribute are exactly the same, and checkout works', async () => {
  const { win, res } = await trip([{ url: AD, ref: IG }, { url: WELCOME }])
  const withPath = await checkout(win)
  const broken = [['path throws', (w) => { w.PilrAttr.path = () => { throw new Error('boom') } }], ['path is null', (w) => { w.PilrAttr.path = () => null }], ['seed throws', (w) => { w.PilrAttr.path = () => []; w.PilrAttr.seed = () => { throw new Error('boom') } }], ['no PilrAttr.path at all', (w) => { delete w.PilrAttr.path }]]
  for (const [name, sabotage] of broken) {
    const w2 = (await trip([{ url: AD, ref: IG }, { url: WELCOME }])).win
    sabotage(w2)
    const r = await checkout(w2)
    assert.equal(r.note, withPath.note, name)
    assert.equal(find(r, 'path'), undefined, name + ': the path is left out')
    assert.equal(JSON.stringify(r.attributes.filter((a) => a.key !== 'path')), JSON.stringify(withPath.attributes.filter((a) => a.key !== 'path')), name)
  }
  // the real checkout, with a path that throws
  const real = await realCheckout((w) => { w.PilrAttr.path = () => { throw new Error('boom') } })
  assert.equal(real.win.nav.to, 'https://checkout.pilrsystems.com/c/test', JSON.stringify(real.alerts))
  assert.equal(real.seen.input.note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  const keys = real.seen.input.attributes.map((a) => a.key)
  assert.ok(keys.includes('order_source') && keys.includes('utm_source') && !keys.includes('path'), keys.join())
})
await test('path: the real checkout sends it as an order attribute, and the note is unchanged', async () => {
  const real = await realCheckout()
  const attrs = Object.fromEntries(real.seen.input.attributes.map((a) => [a.key, a.value]))
  assert.equal(attrs.path, 'META AD')
  assert.equal(real.seen.input.note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  for (const k of ['preorder', 'pilr_gifts', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'landing_page', 'order_source', 'ad_name', 'ad_set', 'last_click', 'attr_via']) assert.ok(attrs[k], k)
})

await test('restore: Klaviyo printing the word "None" for missing values never creates an ad', async () => {
  const none = await trip([{ url: restoreUrl({ pilr_ad: 'None', pilr_adset: 'None', pilr_ad_id: 'None', pilr_ad_time: 'None' }) }])
  assert.equal(pathOf(none.res), 'WELCOME EMAIL')
  assert.equal(none.res.note, 'WELCOME EMAIL | Pre-order')
  assert.equal(none.win.PilrAttr.load().d, undefined)
  const half = await trip([{ url: restoreUrl({ pilr_ad: 'None', pilr_adset: 'NULL', pilr_ad_id: 'undefined', pilr_ad_time: new Date(T0).toISOString() }) }])   // a real time, but every name is blank
  assert.equal(half.win.PilrAttr.load().d, undefined)
  assert.equal(pathOf(half.res), 'WELCOME EMAIL')
})

// ── 6. Klaviyo: the signup never depends on the ad ────────────────────────────────
await test('Klaviyo signup: ad properties added; falls back to a plain signup; never blocks', async () => {
  const calls = []
  let failProperties = false, failAll = false
  globalThis.window = { PilrAttr: { klaviyoProps: () => ({ pilr_ad: 'AD1', pilr_adset: 'SET1', pilr_ad_id: '77', pilr_ad_time: '2026-12-20T12:00:00.000Z' }) } }
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body.data.attributes.profile.data.attributes)
    const bad = failAll || (failProperties && body.data.attributes.profile.data.attributes.properties)
    return bad ? { ok: false, status: 400 } : { ok: true, status: 202 }
  }
  const { subscribeEmailToKlaviyo, adProperties } = await import('../src/shopify.js')
  await subscribeEmailToKlaviyo('a@example.com')
  assert.deepEqual(calls.at(-1), { email: 'a@example.com', properties: { pilr_ad: 'AD1', pilr_adset: 'SET1', pilr_ad_id: '77', pilr_ad_time: '2026-12-20T12:00:00.000Z' } })
  calls.length = 0; failProperties = true
  await subscribeEmailToKlaviyo('b@example.com')                       // Klaviyo refuses the properties: signs up without
  assert.equal(calls.length, 2); assert.deepEqual(calls[1], { email: 'b@example.com' })
  calls.length = 0; failAll = true
  await assert.rejects(subscribeEmailToKlaviyo('c@example.com'), /Klaviyo API 400/)   // a refused address is still refused, as before
  failAll = failProperties = false
  globalThis.window = { PilrAttr: { klaviyoProps: () => { throw new Error('boom') } } }
  assert.equal(JSON.stringify(adProperties()), '{}'); calls.length = 0
  await subscribeEmailToKlaviyo('d@example.com'); assert.deepEqual(calls[0], { email: 'd@example.com' })
  globalThis.window = {}
  assert.equal(JSON.stringify(adProperties()), '{}')
  // no valid ad: no properties
  const none = open(profile(), { url: `${BASE}/` }).PilrAttr.klaviyoProps()
  assert.equal(JSON.stringify(none), '{}')
})

// ── 7. checkout with everything failing ────────────────────────────────────────────
// The real cart script and storefront script, a pretend Shopify, and no real order.
function shopifyFetcher(seen) {
  return async (url, init) => {
    if (!String(url).includes('myshopify.com')) throw new Error('no network in tests: ' + url)
    const input = JSON.parse(init.body).variables.input
    seen.input = input
    const P = seen.win.PilrPricing
    const unit = { '51750564724961': P.USD['pill-pod'], '51750542541025': P.USD['hybrid-pod'], '51750522618081': P.USD['powder-pod'] }
    const gifts = ['51948626641121', '51948626673889']
    const nodes = input.lines.map((l) => {
      const v = l.merchandiseId.split('/').pop(), free = gifts.includes(v), price = free ? 0 : unit[v] || 0
      return { quantity: l.quantity, merchandise: { id: l.merchandiseId }, cost: { subtotalAmount: { amount: String(price * l.quantity), currencyCode: 'USD' }, totalAmount: { amount: '0' } }, discountAllocations: [] }
    })
    nodes.forEach((n) => { n.cost.totalAmount.amount = n.cost.subtotalAmount.amount })
    const subtotal = nodes.reduce((s, n) => s + Number(n.cost.totalAmount.amount), 0)
    const off = P.codeDiscount(subtotal, P.SITE_PERCENT, 'USD')            // Shopify's automatic site-wide discount
    return { json: async () => ({ data: { cartCreate: { cart: { checkoutUrl: 'https://checkout.pilrsystems.com/c/test', discountCodes: [], discountAllocations: [{ discountedAmount: { amount: String(off) } }], lines: { nodes }, cost: { totalAmount: { amount: String(subtotal - off), currencyCode: 'USD' } } }, userErrors: [] } } }) }
  }
}
async function realCheckout(setup, ms = 5000) {
  const p = profile()
  const seen = {}
  const alerts = []
  const win = open(p, { url: AD, load: ['inline'], extra: { fetch: shopifyFetcher(seen), alert: (m) => alerts.push(m) } })
  seen.win = win
  vm.runInContext(PRICING, win); vm.runInContext(STOREFRONT, win)
  vm.runInContext(SOURCE, win)
  win.Intl = Intl
  win.localStorage.setItem('pilr_cart', JSON.stringify({ items: [{ id: 'pill-pod', title: 'Small Pill Pod', price: 24, quantity: 1 }] }))
  vm.runInContext(CART, win)
  if (setup) setup(win)
  const started = Date.now()
  await win.PilrCart.startCheckout(null)
  return { win, seen, alerts, took: Date.now() - started }
}
await test('checkout works end to end and carries the label (nothing failing)', async () => {
  const { win, seen, alerts } = await realCheckout()
  assert.equal(win.nav.to, 'https://checkout.pilrsystems.com/c/test', 'went to checkout: ' + JSON.stringify(alerts))
  assert.equal(seen.input.note, 'META AD: VID-VSL-PRODUCTDEMO-09 | Pre-order')
  const attrs = Object.fromEntries(seen.input.attributes.map((a) => [a.key, a.value]))
  assert.equal(attrs.preorder, 'yes'); assert.equal(attrs.pilr_gifts, 'lines')
  assert.equal(attrs.order_source, 'META AD'); assert.equal(attrs.ad_name, 'VID-VSL-PRODUCTDEMO-09'); assert.equal(attrs.ad_set, 'Broad US')
  assert.equal(attrs.utm_source, 'facebook'); assert.ok(attrs.landing_page)
})
await test('checkout still works when ALL tracking fails (scripts missing, endpoint hangs)', async () => {
  const { win, seen, alerts, took } = await realCheckout((w) => { w.PilrSource = undefined; w.PilrAttr = undefined; w.fetch = ((real) => (url, init) => (String(url).includes('checkout-config') ? new Promise(() => {}) : real(url, init)))(w.fetch) })
  assert.equal(win.nav.to, 'https://checkout.pilrsystems.com/c/test', JSON.stringify(alerts))
  assert.ok(took < 2500, 'took ' + took + ' ms')
  assert.equal(seen.input.note, 'Pre-order placed on the pilr site')   // the old note is used when there is no label
  const attrs = Object.fromEntries(seen.input.attributes.map((a) => [a.key, a.value]))
  assert.equal(attrs.preorder, 'yes'); assert.equal(attrs.pilr_gifts, 'lines')
})
await test('checkout still works when the label code throws or never answers', async () => {
  for (const [name, collect] of [['throws', () => { throw new Error('boom') }], ['rejects', () => Promise.reject(new Error('boom'))], ['never answers', () => new Promise(() => {})]]) {
    const { win, seen, took, alerts } = await realCheckout((w) => { w.PilrSource.collect = collect })
    assert.equal(win.nav.to, 'https://checkout.pilrsystems.com/c/test', name + ' ' + JSON.stringify(alerts))
    assert.ok(took < 2500, name + ' took ' + took + ' ms')
    assert.equal(seen.input.note, 'Pre-order placed on the pilr site', name)
    assert.equal(seen.input.attributes.map((a) => a.key).join(), 'preorder,pilr_gifts', name)
  }
})
await test('the saving script never throws, even with hostile storage and cookies', async () => {
  const win = open(profile(), { url: AD, cookiesBlocked: true, storageBlocked: true })
  assert.ok(win.PilrAttr)
  const broken = open(profile(), { url: AD, extra: { URL: undefined } })        // not even URL parsing available
  assert.ok(true)
  const ugly = open(profile(), { url: `${BASE}/?utm_source=%E0%A4%A&utm_content=%ED%A0%80&ad_id=%00<x>` })
  assert.ok(ugly.PilrAttr)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) { console.log('FAILED: ' + failures.join('; ')); process.exit(1) }
