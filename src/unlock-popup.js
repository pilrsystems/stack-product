// The unlock popup: email, then phone, then done. Added to its pages by vite.config.js (POPUP_PAGES).
//
// An email unlocks 20% off: this saves its own flag, 'pilr-unlocked' = { until }, and public/pilr-cart.js puts FIRST1000
// on the cart as soon as it holds something. Nothing here sets a price or a discount, and the free gifts are not gated.
//
// Shown once per visit (a new tab or browser session shows it again, closing it does not hide it for days): sessionStorage
// 'pilr-popup-shown'. After an email, 'pilr-popup' = { done } stops it for good.
// Not shown while a code is already on the cart, while the unlock lasts, or when Shopify no longer accepts FIRST1000.
import './unlock-popup.css'
import { subscribeEmail, subscribeEmailToKlaviyo, subscribePhoneToKlaviyo } from './shopify.js'
import logoUrl from '../images/logov3-cropped.png'
import podsUrl from '../images/lifestyle_section/popup-pods.webp'
import groupUrl from '../images/lifestyle_section/popup-group.webp'
import scooperUrl from '../images/lifestyle_section/perk-scooper-150.webp'

const CODE = 'FIRST1000'
const STATE_KEY = 'pilr-popup'
const UNLOCK_KEY = 'pilr-unlocked'
const SHOWN_KEY = 'pilr-popup-shown'   // sessionStorage: it has already been on screen in this visit
const OFFER_KEY = 'pilr-popup-offer'   // sessionStorage: Shopify's answer about the code, asked once per visit
const DAY = 24 * 60 * 60 * 1000
const UNLOCK_DAYS = 7
const DELAY_MS = 5000
const SCROLL_AFTER_MS = 5000           // scrolling cannot open it sooner than this
const SCROLL_DEPTH = 0.5
const RETRY_MS = 3000                  // something else is open: look again
const SAVE_WAIT_MS = 5000              // longest wait for a sign-up before moving on
const SCRIPTS = ['/pilr-pricing.js?v=20261204a', '/pilr-storefront.js?v=20261206a']   // for pages without a cart (guides)

function read(store, key) {
  try { return JSON.parse(window[store].getItem(key)) } catch (_) { return null }
}
function write(store, key, value) {
  try { window[store].setItem(key, JSON.stringify(value)) } catch (_) {}
}

// Storage that cannot be written would bring the popup back on every page, so then it is not shown at all.
function storageWorks() {
  try { localStorage.setItem('pilr-popup-test', '1'); localStorage.removeItem('pilr-popup-test'); return true } catch (_) { return false }
}
function eligible() {
  const state = read('localStorage', STATE_KEY) || {}
  const unlock = read('localStorage', UNLOCK_KEY)
  if (!storageWorks() || state.done || read('sessionStorage', SHOWN_KEY)) return false
  if (unlock && unlock.until > Date.now()) return false
  return !read('localStorage', 'pilr-promo')   // unlocked with the product page button, or another code is on the cart
}
function busy() {
  if (document.hidden) return true
  if (document.querySelector('.cart-drawer.open, .cur-modal.open, .nav-links.open, .nav-links--open')) return true
  const el = document.activeElement
  return !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = src
    s.onload = resolve
    s.onerror = reject
    document.head.appendChild(s)
  })
}
async function needPricing() {
  if (!window.PilrPricing) await loadScript(SCRIPTS[0])
  if (!window.PilrStorefront) await loadScript(SCRIPTS[1])
}
// False only when Shopify answers that FIRST1000 does not apply (used up or switched off). No answer is not a refusal.
// The question is a throwaway cart with one pod: nothing is ordered and no code use is counted. It goes without the visitor's Shopify
// tracking ids, so it never shows up as that visitor adding to a cart.
async function offerOpen() {
  const known = read('sessionStorage', OFFER_KEY)
  if (known !== null) return known
  try {
    const S = window.PilrStorefront
    const made = await S.createCart({ items: [{ id: 'powder-pod', quantity: 1 }], variants: S.variantsFor(location.hostname), code: CODE, anonymous: true })
    const found = made.cart.discountCodes.find((d) => d.code.toUpperCase() === CODE)
    if (!made.cart.lines.nodes.length || !found) return true
    write('sessionStorage', OFFER_KEY, found.applicable)
    return found.applicable
  } catch (_) {
    return true
  }
}

// The shopper's country: the currency picker's, or (pages without it) their saved choice, or what Cloudflare sees.
async function country() {
  const c = window.PilrCurrency
  if (c && c.state.countries.length) return c.country()
  try {
    const saved = localStorage.getItem('pilr_country')
    if (saved) return saved
    const res = await fetch('/api/geo')
    return (res.ok && (await res.json()).country) || 'US'
  } catch (_) {
    return 'US'
  }
}

function logConsent(value, source) {
  const record = { email: value, consent_given: true, timestamp: new Date().toISOString(), page_url: location.href, privacy_policy_version: '2026-03-24', terms_version: '2026-03-24', source }
  write('localStorage', 'pilr_consent_log', (read('localStorage', 'pilr_consent_log') || []).concat(record))
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const rejected = (err) => /Klaviyo API 400/.test(err && err.message)   // Klaviyo refused what was typed
// Resolves to false when Klaviyo refuses the value; anything else (slow, offline) does not hold the shopper up.
function accepted(request) {
  const answer = request.then(() => true, (err) => { console.warn('[popup] sign-up:', err); return !rejected(err) })
  return Promise.race([answer, wait(SAVE_WAIT_MS).then(() => true)])
}

const LOCK_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="11" width="15" height="10" rx="1.5"/><path d="M8 11V7a4 4 0 0 1 7.7-1.5"/></svg>'
const TRUCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="7" width="12" height="9" rx="1"/><path d="M14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="1.6"/><circle cx="17" cy="18" r="1.6"/></svg>'
const photo = (name, src, width, height, alt) => `<div class="up-photo up-photo--${name}"><img src="${src}" alt="${alt}" width="${width}" height="${height}"></div>`
const POD_IDS = ['pill-pod', 'hybrid-pod', 'powder-pod']
const hasPods = () => ((read('localStorage', 'pilr_cart') || {}).items || []).some((i) => POD_IDS.includes(i.id))

function emailScreen() {
  return `
    <p class="up-label">Pre-order offer</p>
    <h2 class="up-title up-title--offer" id="up-title">20% OFF</h2>
    <p class="up-line">On your entire order.</p>
    ${photo('floor', podsUrl, 817, 659, 'Open pilr pods filled with powder, pills, capsules and gummies')}
    <form class="up-form" novalidate>
      <input class="up-input" type="email" name="email" placeholder="your@email.com" aria-label="Email address" autocomplete="email" inputmode="email" autocapitalize="off" spellcheck="false">
      <p class="up-error" role="alert" hidden></p>
      <button type="submit" class="up-btn">Unlock 20% off</button>
    </form>
    <p class="up-legal up-legal--email">By signing up, you agree to receive marketing communications<br>from pilr. See our <a href="/privacy-policy" target="_blank">Privacy Policy</a>.</p>`
}
function smsScreen(where) {
  const P = window.PilrPricing
  const row = (cls, icon, name, value) => `<li class="up-row ${cls}"><span class="up-row-icon">${icon}</span><span class="up-row-name">${name}</span><span class="up-row-price"><s>$${value}</s> <b>FREE</b></span></li>`
  return `
    <p class="up-chip">${LOCK_OPEN}<span>20% off unlocked</span></p>
    <h2 class="up-title up-title--caps" id="up-title">Almost finished.</h2>
    <p class="up-line">Add your number to unlock free gifts.</p>
    <ul class="up-rows">
      ${row('up-row--ship', TRUCK, 'Free shipping', P.SHIPPING_VALUE)}
      ${row('up-row--scooper', `<img src="${scooperUrl}" alt="" width="150" height="138">`, 'Free Travel Scooper', P.USD.scooper)}
    </ul>
    <form class="up-form" novalidate>
      <div class="up-phone">
        <select class="up-country" name="country" aria-label="Country">
          <option value="US">US</option>
          <option value="CA"${where === 'CA' ? ' selected' : ''}>CA</option>
        </select>
        <input class="up-input" type="tel" name="phone" placeholder="(555) 555-5555" aria-label="Phone number" autocomplete="tel-national" inputmode="tel">
      </div>
      <p class="up-error" role="alert" hidden></p>
      <button type="submit" class="up-btn">Unlock free gifts</button>
    </form>
    <button type="button" class="up-skip">Skip this step</button>
    <p class="up-legal"><span>Agree to recurring marketing texts from pilr by clicking above.</span> <span>Msg/data rates may apply. Reply STOP to cancel.</span> <span><a href="/privacy-policy" target="_blank">View Terms &amp; Privacy</a>.</span></p>`
}
// all: the phone number was given. The cart is usually still empty here, so it only says "in your cart" when it has pods.
function doneScreen(all) {
  const line = all ? `Your discount code and gifts<br>${hasPods() ? 'are' : 'will be'} in your cart.` : 'Applied when you add your pods.'
  return `
    <h2 class="up-title up-title--done" id="up-title">${all ? 'Done.' : '20% off unlocked.'}</h2>
    <p class="up-line">${line}</p>
    <button type="button" class="up-btn up-continue">Continue shopping</button>
    ${photo('float', groupUrl, 600, 765, 'Open pilr pods filled with powder, capsules and gummies')}`
}

function open(where) {
  const root = document.createElement('div')
  root.className = 'up'
  root.innerHTML =
    '<div class="up-card" role="dialog" aria-modal="true" aria-labelledby="up-title" tabindex="-1">' +
      '<button type="button" class="up-x" aria-label="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg></button>' +
      `<img class="up-logo" src="${logoUrl}" alt="pilr" width="317" height="217">` +
      '<div class="up-screen"></div>' +
    '</div>'
  const card = root.querySelector('.up-card')
  const screen = root.querySelector('.up-screen')
  const before = document.activeElement
  let step = 'email'
  let email = ''

  function show(name, html) {
    step = name
    screen.innerHTML = html
    root.dataset.step = name
    card.scrollTop = 0
    if (name === 'sms') showShipping(where)
    card.focus({ preventScroll: true })   // never the field: that would open the keyboard unasked
  }
  // Free shipping is for US orders only.
  function showShipping(code) {
    const row = screen.querySelector('.up-row--ship')
    if (row) row.hidden = code !== 'US'
  }
  const onCountry = () => { if (window.PilrCurrency) { where = window.PilrCurrency.country(); showShipping(where) } }

  function close() {
    window.removeEventListener('pilr:currency-changed', onCountry)
    window.removeEventListener('keydown', onKey, true)
    if (window.visualViewport) window.visualViewport.removeEventListener('resize', fit)
    document.documentElement.classList.remove('up-open')
    root.remove()
    if (before && before.focus) before.focus({ preventScroll: true })
  }
  // The X, the Escape key and (on wide screens) a click beside the card.
  function dismiss() {
    if (step === 'email') close()
    else if (step === 'sms') show('skipped', doneScreen(false))
    else close()
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); dismiss(); return }
    if (e.key !== 'Tab') return
    const list = [...card.querySelectorAll('button, input, select, a[href]')].filter((el) => !el.disabled && el.offsetParent)
    if (!list.length) return
    const i = list.indexOf(document.activeElement)
    const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i === list.length - 1 ? 0 : i + 1)
    e.preventDefault()
    list[next].focus()
  }
  // With the keyboard up, the popup takes only the space above it, and the field and its button are kept in view.
  function fit() {
    const v = window.visualViewport
    const keyboard = window.innerHeight - v.height > 120
    root.style.height = keyboard ? v.height + 'px' : ''
    root.style.top = keyboard ? v.offsetTop + 'px' : ''
    if (keyboard) keepInView()
  }
  function keepInView() {
    const field = document.activeElement
    if (!field || !card.contains(field) || !/^(INPUT|SELECT)$/.test(field.tagName)) return
    const button = field.closest('form').querySelector('.up-btn')
    const box = card.getBoundingClientRect()
    const under = button.getBoundingClientRect().bottom + 12 - box.bottom
    if (under > 0) card.scrollTop += Math.min(under, field.getBoundingClientRect().top - box.top - 12)
  }

  function fail(form, message) {
    const error = form.querySelector('.up-error')
    error.textContent = message
    error.hidden = !message
  }
  async function submit(form, task) {
    const button = form.querySelector('.up-btn')
    const label = button.textContent
    button.disabled = true
    button.textContent = 'Saving…'
    fail(form, '')
    const ok = await task()
    button.disabled = false
    button.textContent = label
    return ok
  }
  async function sendEmail(form) {
    const value = form.elements.email.value.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) { fail(form, 'Please enter a valid email address.'); return }
    const ok = await submit(form, async () => {
      const shopify = Promise.race([subscribeEmail(value).catch((err) => console.warn('[popup] Shopify sign-up:', err)), wait(SAVE_WAIT_MS)])
      const [klaviyo] = await Promise.all([accepted(subscribeEmailToKlaviyo(value)), shopify])
      return klaviyo
    })
    if (!ok) { fail(form, 'Please check your email address.'); return }
    if (step !== 'email' || !root.isConnected) return
    email = value
    logConsent(email, 'unlock_popup_email')
    window._learnq = window._learnq || []
    window._learnq.push(['identify', { $email: email }])
    unlock()
    show('sms', smsScreen(where))
  }
  function unlock() {
    write('localStorage', STATE_KEY, { done: true })
    write('localStorage', UNLOCK_KEY, { until: Date.now() + UNLOCK_DAYS * DAY })
    if (window.PilrCart) window.PilrCart.refreshUnlock()
  }
  async function sendPhone(form) {
    let digits = form.elements.phone.value.replace(/\D/g, '')
    if (digits.length === 11 && digits[0] === '1') digits = digits.slice(1)
    if (!/^[2-9]\d{9}$/.test(digits)) { fail(form, 'Please enter a 10-digit phone number.'); return }
    const phone = '+1' + digits   // the US and Canada share the code
    const ok = await submit(form, () => accepted(subscribePhoneToKlaviyo(phone, email)))
    if (!ok) { fail(form, 'Please check your phone number.'); return }
    if (step !== 'sms' || !root.isConnected) return
    logConsent(phone, 'unlock_popup_phone')
    show('done', doneScreen(true))
  }

  root.addEventListener('submit', (e) => {
    e.preventDefault()
    if (e.target.querySelector('.up-btn').disabled) return
    if (step === 'email') sendEmail(e.target)
    else if (step === 'sms') sendPhone(e.target)
  })
  root.addEventListener('click', (e) => {
    if (e.target === root || e.target.closest('.up-x')) dismiss()
    else if (e.target.closest('.up-skip')) show('skipped', doneScreen(false))
    else if (e.target.closest('.up-continue')) close()
  })
  root.addEventListener('focusin', () => setTimeout(keepInView, 300))
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('pilr:currency-changed', onCountry)
  if (window.visualViewport) window.visualViewport.addEventListener('resize', fit)

  write('sessionStorage', SHOWN_KEY, true)
  document.documentElement.classList.add('up-open')
  document.body.appendChild(root)
  show('email', emailScreen())
}

// ── When: 5 seconds after the page loads, or halfway down it. Never at load. ──
function arm() {
  if (!eligible()) return
  const start = Date.now()
  let working = false
  let finished = false
  let again = null
  const timer = setTimeout(attempt, DELAY_MS)
  // Shopify's answer about the code is fetched a little ahead, so the popup is on screen at 5 seconds, not after the question.
  const ahead = setTimeout(() => { if (eligible()) needPricing().then(offerOpen).catch(() => {}) }, DELAY_MS - 3000)
  function onScroll() {
    const room = document.documentElement.scrollHeight - window.innerHeight
    if (room > 200 && Date.now() - start >= SCROLL_AFTER_MS && window.scrollY / room >= SCROLL_DEPTH) attempt()
  }
  function stop() {
    finished = true
    clearTimeout(timer)
    clearTimeout(ahead)
    clearTimeout(again)
    window.removeEventListener('scroll', onScroll)
  }
  function later() {
    clearTimeout(again)
    again = setTimeout(attempt, RETRY_MS)
  }
  async function attempt() {
    if (working || finished) return
    if (!eligible()) { stop(); return }
    if (busy()) { later(); return }
    working = true
    try {
      await needPricing()
      if (!(await offerOpen())) { stop(); return }
      const where = await country()
      // things can have changed while waiting
      if (!eligible()) { stop(); return }
      if (busy()) { later(); return }
      stop()
      open(where)
    } catch (err) {
      console.warn('[popup] not shown:', err)
      stop()
    } finally {
      working = false
    }
  }
  window.addEventListener('scroll', onScroll, { passive: true })
}

if (document.readyState === 'complete') arm()
else window.addEventListener('load', arm, { once: true })
