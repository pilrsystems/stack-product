/* ─────────────────────────────────────────────
   Free gifts on orders from Shopify's own checkout.

   Orders with GIFT LINES (hidden one-item bundles around the real lid and scooper): Shopify moves the stock itself,
   so this only checks the number of gifts. More than the pods on the order allow: the order is tagged
   gift-over-limit and its fulfillment is held (tag gift-held, or gift-hold-failed if the app may not hold).

   Orders WITHOUT gift lines (placed before the gift lines, or from a page loaded before them): the gifts are only
   implied, so Shopify does not move their stock. Shopify calls this
   (webhooks: order creation, cancellation, edit, refund create) and it adjusts the stock to match the order:
     lids    = 1 per 3 pods, rounded up
     scooper = 1 if there is any Powder Pod (never more than 1)        (the rule: public/pilr-pricing.js gifts())
   Gifts go back into stock ONLY when pods are restocked on a cancel or refund ("Restock items" ticked).
   So the pods that count = every pod ever on the order, minus the units Shopify recorded as restocked.
   Shopify records a restock in one of two places:
     - on a refund (restock type per line), or
     - for "Cancel order" with restock and the refund left for later: NO refund at all, only the timeline event
       restock_line_items at the moment of cancelling. That cancel restocks everything still on the order.
   Cancelling or refunding without restock changes nothing: the customer may have kept the gifts.

   The webhook body is only used for the order id; the order itself is read from Shopify. What has been taken from
   stock is saved on the order (metafield pilr.gift_stock), and only the difference is adjusted, so repeated or
   out-of-order webhooks cannot count twice. Each adjustment carries gid://pilr-free-gift/Order/<order number>.

   Environment (Cloudflare):
     SHOPIFY_WEBHOOK_SECRET   signing key from Shopify admin > Settings > Notifications > Webhooks
     GIFT_INVENTORY=on        required on the live site (set at the switch). Previews are always on, TEST pods only.
     SHOPIFY_STORE_DOMAIN, SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET   app scopes: read_orders, write_orders,
                              read_products, write_inventory, read_ and write_merchant_managed_fulfillment_orders
──────────────────────────────────────────────── */
import '../../public/pilr-pricing.js'
import '../../public/pilr-storefront.js'   // isTestHost and the variant ids

const API_VERSION = '2026-07'
const LOCATION_ID = 'gid://shopify/Location/90645102817'   // Town Creek Dr, the store's only location
const TOPICS = ['orders/create', 'orders/cancelled', 'orders/edited', 'refunds/create']

// Previews never touch real stock: they use separate TEST products, found by SKU. Each side also keeps its own
// record on the order, so a test order seen by the live site (or a real order seen by a preview) means nothing to it.
export const SETTINGS = {
  live: { ledgerKey: 'gift_stock', gifts: { lid: { variant: '51750601097441' }, scooper: { variant: '51750588547297' } } },
  test: { ledgerKey: 'gift_stock_test', gifts: { lid: { sku: 'PILR-TEST-LID' }, scooper: { sku: 'PILR-TEST-SCOOPER' } } },
}

const gid = (type, id) => `gid://shopify/${type}/${id}`
const NONE = { lid: 0, scooper: 0 }

// order: as returned by ORDER_QUERY. -> { 'pill-pod': n, ... } counting the pods whose gifts should be out of stock.
const RESTOCKED = ['RETURN', 'CANCEL', 'LEGACY_RESTOCK']   // Shopify's restock types; NO_RESTOCK is the other one
const SAME_ACTION_MS = 10_000   // the restock event and the cancellation are written within a second or so of each other

export function cancelRestocked(order) {
  if (!order.cancelledAt) return false
  const at = Date.parse(order.cancelledAt)
  return ((order.events && order.events.nodes) || []).some((e) => e.action === 'restock_line_items' && Math.abs(Date.parse(e.createdAt) - at) <= SAME_ACTION_MS)
}

export function podsOnOrder(order, variants) {
  const P = globalThis.PilrPricing
  const idOf = {}
  P.POD_IDS.forEach((id) => { idOf[gid('ProductVariant', variants[id])] = id })
  const everything = cancelRestocked(order)
  const out = {}         // line id -> units refunded without restock before such a cancel (their gifts stay out)
  const restocked = {}   // line id -> units put back into stock by a refund
  for (const refund of order.refunds || []) {
    // After a restocking cancel, a later "no restock" refund is only the money: those units are already back.
    const earlier = everything && Date.parse(refund.createdAt) < Date.parse(order.cancelledAt) - SAME_ACTION_MS
    for (const r of refund.refundLineItems.nodes) {
      if (RESTOCKED.includes(r.restockType)) restocked[r.lineItem.id] = (restocked[r.lineItem.id] || 0) + r.quantity
      else if (earlier) out[r.lineItem.id] = (out[r.lineItem.id] || 0) + r.quantity
    }
  }
  const qty = {}
  for (const line of order.lineItems.nodes) {
    const id = line.variant && idOf[line.variant.id]
    if (!id) continue
    const n = everything ? (out[line.id] || 0) : Math.max(0, line.quantity - (restocked[line.id] || 0))
    qty[id] = (qty[id] || 0) + n
  }
  return qty
}

const giftKinds = () => Object.fromEntries(Object.entries(globalThis.PilrStorefront.GIFT_VARIANTS).map(([kind, id]) => [gid('ProductVariant', id), kind]))
const giftKind = (line, kinds) => kinds[line.lineItemGroup && line.lineItemGroup.variantId] || kinds[line.variant && line.variant.id]

export function hasGiftLines(order) {
  const kinds = giftKinds()
  return (order.customAttributes || []).some((a) => a.key === 'pilr_gifts') || order.lineItems.nodes.some((l) => giftKind(l, kinds))
}

// Gift units on the order next to what its pods allow, counting what is on the order now (after any edit).
export function giftExcess(order, variants) {
  const P = globalThis.PilrPricing, kinds = giftKinds()
  const idOf = Object.fromEntries(P.POD_IDS.map((id) => [gid('ProductVariant', variants[id]), id]))
  const found = { lid: 0, scooper: 0 }, qty = {}
  for (const line of order.lineItems.nodes) {
    const n = line.currentQuantity ?? line.quantity
    const kind = giftKind(line, kinds)
    const pod = line.variant && idOf[line.variant.id]
    if (kind) found[kind] += n
    else if (pod) qty[pod] = (qty[pod] || 0) + n
  }
  const allowed = P.gifts(qty)
  return { found, allowed, over: found.lid > allowed.lid || found.scooper > allowed.scooper }
}

const addTags = (api, id, tags) => api(`mutation Tag($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`, { id, tags })

// Tags and holds an order with too many free gifts. Nothing else on the order is changed. A hold that staff have
// released is not put back (tag gift-held).
export async function guardGifts(api, order, variants) {
  const result = giftExcess(order, variants)
  if (!result.over || (order.tags || []).includes('gift-held')) return result
  await addTags(api, order.id, ['gift-over-limit'])
  try {
    const data = await api(`query Holds($id: ID!) { order(id: $id) { fulfillmentOrders(first: 20) { nodes { id status } } } }`, { id: order.id })
    for (const fo of data.order.fulfillmentOrders.nodes.filter((f) => f.status === 'OPEN')) {
      const held = await api(`mutation Hold($id: ID!, $hold: FulfillmentOrderHoldInput!) { fulfillmentOrderHold(id: $id, fulfillmentHold: $hold) { userErrors { message } } }`,
        { id: fo.id, hold: { reason: 'OTHER', reasonNotes: `Too many free gifts: ${result.found.lid} lids (allowed ${result.allowed.lid}), ${result.found.scooper} scoopers (allowed ${result.allowed.scooper})` } })
      const errors = held.fulfillmentOrderHold.userErrors
      if (errors.length) throw new Error(errors.map((e) => e.message).join('; '))
    }
  } catch (err) {
    if (!/ACCESS_DENIED|access denied/i.test(err.message)) throw err   // anything temporary: Shopify retries
    console.error('gift hold not permitted', order.name, err.message)
    await addTags(api, order.id, ['gift-hold-failed'])
    return { ...result, held: false }
  }
  await addTags(api, order.id, ['gift-held'])
  return { ...result, held: true }
}

// Gift stock moved here (orders without gift lines). Live: only orders from Shopify's checkout placed through the site. Draft orders already carry the gifts as lines.
// Preview: orders with TEST pods and no real pod (draft orders allowed, so test orders can be made in the admin).
export function isEligible(order, variants, isTest) {
  const P = globalThis.PilrPricing, S = globalThis.PilrStorefront
  const idsIn = (set) => P.POD_IDS.map((id) => gid('ProductVariant', set[id]))
  const has = (set) => order.lineItems.nodes.some((l) => l.variant && idsIn(set).includes(l.variant.id))
  if (!has(variants) || hasGiftLines(order)) return false
  if (isTest) return !has(S.variantsFor('pilrsystems.com'))
  return order.sourceName !== 'shopify_draft_order' && (order.customAttributes || []).some((a) => a.key === 'preorder')
}

const ORDER_QUERY = `query GiftOrder($id: ID!, $key: String!) { order(id: $id) { id name sourceName cancelledAt tags
  events(first: 100, reverse: true) { nodes { createdAt ... on BasicEvent { action } } } customAttributes { key value }
  ledger: metafield(namespace: "pilr", key: $key) { value compareDigest }
  lineItems(first: 100) { nodes { id quantity currentQuantity variant { id } lineItemGroup { variantId } } }
  refunds(first: 50) { createdAt refundLineItems(first: 100) { nodes { quantity restockType lineItem { id } } } } } }`

async function saveLedger(api, orderId, key, ledger, compareDigest) {
  const data = await api(`mutation Save($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { metafields { compareDigest } userErrors { message } } }`,
    { m: [{ ownerId: orderId, namespace: 'pilr', key, type: 'json', value: JSON.stringify(ledger), compareDigest }] })
  const errors = data.metafieldsSet.userErrors
  if (errors.length) throw new Error('ledger not saved: ' + errors.map((e) => e.message).join('; '))   // someone else got there: Shopify retries
  return data.metafieldsSet.metafields[0].compareDigest
}

async function inventoryItem(api, gift) {
  const data = gift.variant
    ? await api(`query V($id: ID!) { productVariant(id: $id) { inventoryItem { id } } }`, { id: gid('ProductVariant', gift.variant) })
    : await api(`query V($q: String!) { productVariants(first: 2, query: $q) { nodes { sku inventoryItem { id } } } }`, { q: 'sku:' + gift.sku })
  const found = gift.variant ? [data.productVariant].filter(Boolean) : data.productVariants.nodes.filter((v) => v.sku === gift.sku)
  if (found.length !== 1) throw new Error('gift product not found: ' + (gift.sku || gift.variant))
  return found[0].inventoryItem.id
}

// api(query, variables) -> data. Brings the gift stock in line with the order. Safe to run any number of times.
export async function syncGiftStock(api, orderId, { variants, gifts, ledgerKey, isTest }) {
  const changes = []
  for (let pass = 0; pass < 4; pass++) {
    const { order } = await api(ORDER_QUERY, { id: orderId, key: ledgerKey })
    if (!order) throw new Error('order not found')
    let ledger = order.ledger ? JSON.parse(order.ledger.value) : null
    let digest = order.ledger ? order.ledger.compareDigest : null
    if (!ledger && hasGiftLines(order)) {
      if (isTest || order.cancelledAt) return { order: order.name, skipped: 'gift lines: Shopify moves the stock', changes }
      return { order: order.name, skipped: 'gift lines: Shopify moves the stock', guard: await guardGifts(api, order, variants), changes }
    }
    if (!ledger && !isEligible(order, variants, isTest)) return { skipped: 'not a gift order', changes }

    if (!ledger || !ledger.pending) {
      const applied = ledger ? ledger.applied : NONE
      const target = globalThis.PilrPricing.gifts(podsOnOrder(order, variants))
      if (target.lid === applied.lid && target.scooper === applied.scooper) return { order: order.name, applied, changes }
      // Written down BEFORE the stock moves; only one of two simultaneous webhooks can win this.
      ledger = { applied, seq: (ledger ? ledger.seq : 0) + 1, pending: target, groups: (ledger && ledger.groups) || [] }
      digest = await saveLedger(api, orderId, ledgerKey, ledger, digest)
    }

    const groups = [...(ledger.groups || [])]   // the id of every stock change, for the reconciliation check
    // delta is the stock change: more gifts on the order = less stock.
    for (const key of ['lid', 'scooper']) {
      const delta = ledger.applied[key] - ledger.pending[key]
      if (!delta) continue
      const number = String(order.name).replace(/\D/g, '')
      const data = await api(`mutation Adjust($input: InventoryAdjustQuantitiesInput!, $key: String!) { inventoryAdjustQuantities(input: $input) @idempotent(key: $key) { inventoryAdjustmentGroup { id } userErrors { message } } }`, {
        key: `pilr-gift-${orderId.split('/').pop()}-${ledger.seq}-${key}`,   // a retry of this same step is applied once
        input: {
          name: 'available',
          reason: delta < 0 ? 'promotion' : 'restock',
          referenceDocumentUri: `gid://pilr-free-gift/Order/${number}`,
          changes: [{ inventoryItemId: await inventoryItem(api, gifts[key]), locationId: LOCATION_ID, delta, changeFromQuantity: null }],
        },
      })
      const errors = data.inventoryAdjustQuantities.userErrors
      if (errors.length) throw new Error('stock not adjusted: ' + errors.map((e) => e.message).join('; '))
      const group = data.inventoryAdjustQuantities.inventoryAdjustmentGroup
      if (group) groups.push(group.id)
      changes.push({ gift: key, delta, note: `Free gift — Order ${order.name}` })
    }
    await saveLedger(api, orderId, ledgerKey, { applied: ledger.pending, seq: ledger.seq, groups }, digest)
  }
  throw new Error('order kept changing')
}

export async function validSignature(rawBody, signature, secret) {
  if (!signature || !secret) return false
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  let given
  try { given = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)) } catch (_) { return false }
  return crypto.subtle.verify('HMAC', key, given, enc.encode(rawBody))
}

async function adminApi(env) {
  const domain = env.SHOPIFY_STORE_DOMAIN
  const res = await fetch(`https://${domain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.SHOPIFY_CLIENT_ID, client_secret: env.SHOPIFY_CLIENT_SECRET }),
  })
  const token = (await res.json().catch(() => ({}))).access_token
  if (!token) throw new Error('Shopify token exchange failed: HTTP ' + res.status)
  return async (query, variables) => {
    const r = await fetch(`https://${domain}/admin/api/${API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables }),
    })
    const payload = await r.json()
    if (!r.ok || payload.errors || !payload.data) throw new Error('Shopify: ' + JSON.stringify(payload.errors || r.status).slice(0, 400))
    return payload.data
  }
}

// Any reply other than 200 makes Shopify try the webhook again later.
export async function handleWebhook(request, env, makeApi = adminApi) {
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  if (request.method !== 'POST') return reply(405, { error: 'POST only' })
  const raw = await request.text()
  if (!await validSignature(raw, request.headers.get('x-shopify-hmac-sha256'), env.SHOPIFY_WEBHOOK_SECRET)) return reply(401, { error: 'bad signature' })
  const topic = request.headers.get('x-shopify-topic')
  if (!TOPICS.includes(topic)) return reply(200, { skipped: 'topic ' + topic })
  const S = globalThis.PilrStorefront
  const host = new URL(request.url).hostname
  const isTest = S.isTestHost(host)
  if (!isTest && String(env.GIFT_INVENTORY || '').toLowerCase() !== 'on') return reply(200, { skipped: 'GIFT_INVENTORY is not on' })
  try {
    const body = JSON.parse(raw)
    const id = topic === 'orders/edited' ? body.order_edit && body.order_edit.order_id : topic === 'refunds/create' ? body.order_id : body.id
    if (!/^\d+$/.test(String(id))) return reply(200, { skipped: 'no order id' })
    const result = await syncGiftStock(await makeApi(env), gid('Order', id), { variants: S.variantsFor(host), ...SETTINGS[isTest ? 'test' : 'live'], isTest })
    console.log('gift stock', topic, id, JSON.stringify(result))
    return reply(200, result)
  } catch (err) {
    console.error('gift stock failed', topic, err && err.message)
    return reply(500, { error: 'will retry' })
  }
}
