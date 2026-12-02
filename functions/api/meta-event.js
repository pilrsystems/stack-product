// POST /api/meta-event -> forwards ViewContent and AddToCart to Meta's Conversions API (server side).
// public/pilr-meta.js sends the same event to the browser pixel and posts it here with the SAME event_id,
// so Meta counts each event once. Checkout events are NOT sent from here: Shopify's Facebook & Instagram app sends them.
//
// Secrets (Cloudflare Pages > Settings > Variables and Secrets, never in client code):
//   META_CAPI_TOKEN       the Conversions API access token (without it this function does nothing and answers 204)
//   META_TEST_EVENT_CODE  optional: while set, events go to Events Manager > Test events only (use on Preview, delete for Production)

const PIXEL_ID = '929197486722158'
const GRAPH = 'https://graph.facebook.com/v21.0/' + PIXEL_ID + '/events'
const EVENTS = ['ViewContent', 'AddToCart']
const HOST_OK = /^(www\.)?pilrsystems\.com$|\.stack-product-dpu\.pages\.dev$|^stack-product-dpu\.pages\.dev$/
const FB_COOKIE = /^fb\.\d\.\d{10,14}\.[\w.-]{1,300}$/

const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : undefined)

// Only the fields the browser pixel sends for these two events, with the right types.
function cleanCustomData(c) {
  c = c && typeof c === 'object' ? c : {}
  const out = {}
  if (c.content_type === 'product') out.content_type = 'product'
  if (str(c.content_name, 120)) out.content_name = c.content_name
  if (str(c.currency, 3)) out.currency = c.currency.toUpperCase()
  if (typeof c.value === 'number' && isFinite(c.value) && c.value >= 0 && c.value < 100000) out.value = c.value
  if (Array.isArray(c.content_ids)) out.content_ids = c.content_ids.slice(0, 20).map(String).filter((s) => s.length <= 40)
  if (Array.isArray(c.contents)) {
    out.contents = c.contents.slice(0, 20)
      .filter((x) => x && typeof x === 'object' && x.id != null)
      .map((x) => ({ id: String(x.id).slice(0, 40), quantity: Math.max(1, Math.min(999, parseInt(x.quantity, 10) || 1)) }))
  }
  return out
}

export async function onRequestPost({ request, env }) {
  if (!env.META_CAPI_TOKEN) return json(204)   // not configured: do nothing

  let host = ''
  try { host = new URL(request.headers.get('Origin') || '').hostname } catch (_) {}
  if (!HOST_OK.test(host)) return json(403, { error: 'origin' })

  let b
  try {
    const text = await request.text()
    if (text.length > 8000) return json(413, { error: 'too large' })
    b = JSON.parse(text)
  } catch (_) { return json(400, { error: 'bad json' }) }

  if (!b || EVENTS.indexOf(b.event_name) === -1) return json(400, { error: 'event' })
  const eventId = str(b.event_id, 64)
  if (!eventId) return json(400, { error: 'event_id' })
  let url = ''
  try { const u = new URL(b.event_source_url); if (HOST_OK.test(u.hostname)) url = u.origin + u.pathname } catch (_) {}
  if (!url) return json(400, { error: 'url' })

  // Meta wants seconds; accept the browser's time only if it is recent, otherwise use ours.
  const now = Math.floor(Date.now() / 1000)
  const t = Number(b.event_time)
  const eventTime = t > now - 3600 && t <= now + 60 ? Math.floor(t) : now

  const user = { client_user_agent: request.headers.get('User-Agent') || undefined }
  const ip = request.headers.get('CF-Connecting-IP')
  if (ip) user.client_ip_address = ip
  if (typeof b.fbp === 'string' && FB_COOKIE.test(b.fbp)) user.fbp = b.fbp
  if (typeof b.fbc === 'string' && FB_COOKIE.test(b.fbc)) user.fbc = b.fbc

  const payload = {
    data: [{
      event_name: b.event_name,
      event_time: eventTime,
      event_id: eventId,
      event_source_url: url,
      action_source: 'website',
      user_data: user,
      custom_data: cleanCustomData(b.custom_data),
    }],
    access_token: env.META_CAPI_TOKEN,
  }
  const test = String(env.META_TEST_EVENT_CODE || '').trim()
  if (test) payload.test_event_code = test

  let res
  try {
    res = await fetch(GRAPH, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  } catch (e) {
    console.error('meta-event: request failed', e && e.message)
    return json(502, { error: 'meta unreachable' })
  }
  const text = await res.text()
  if (!res.ok) console.error('meta-event: Meta answered', res.status, text.slice(0, 300))
  // In test mode show Meta's answer (it carries the events_received count and any error); otherwise stay quiet.
  return test ? new Response(text, { status: res.ok ? 200 : 502, headers: { 'Content-Type': 'application/json' } }) : json(res.ok ? 204 : 502)
}

export async function onRequest() {
  return json(405, { error: 'POST only' })
}
