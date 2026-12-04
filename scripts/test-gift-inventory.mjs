// node scripts/test-gift-inventory.mjs : the gift-stock webhook against a pretend Shopify. Nothing leaves this computer.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { handleWebhook } from '../netlify/functions/gift-inventory.mjs'

const P = globalThis.PilrPricing, S = globalThis.PilrStorefront
for (const [pods, powder, lid] of [[1, 0, 1], [3, 1, 1], [4, 2, 2], [6, 6, 2], [7, 0, 3], [9, 1, 3]]) {
  assert.deepEqual(P.gifts({ 'pill-pod': pods - powder, 'powder-pod': powder }), { lid, scooper: powder ? 1 : 0 })
}
const env = { SHOPIFY_WEBHOOK_SECRET: 's' }
const PREVIEW = 'https://x.stack-product-dpu.pages.dev', LIVE = 'https://pilrsystems.com'
function shop(variants, extra = {}) {
  const line = (id, pod, n) => ({ id, quantity: n, variant: { id: 'gid://shopify/ProductVariant/' + variants[pod] } })
  const state = { stock: { lid: 100, scooper: 100 }, log: [], keys: new Set(), digest: 0, ledgers: {}, failAfterAdjust: false,
    order: { id: 'gid://shopify/Order/5', name: '#1070', cancelledAt: null, sourceName: 'web', customAttributes: [{ key: 'preorder', value: 'yes' }],
      lineItems: { nodes: [line('a', 'pill-pod', 2), line('b', 'powder-pod', 2)] }, refunds: [], ...extra } }
  state.api = async (q, v) => {
    await null
    if (q.includes('GiftOrder')) return { order: structuredClone({ ...state.order, ledger: state.ledgers[v.key] || null }) }
    if (q.includes('productVariants(')) return { productVariants: { nodes: [{ sku: v.q.slice(4), inventoryItem: { id: v.q.includes('LID') ? 'lid' : 'scooper' } }] } }
    if (q.includes('productVariant(')) return { productVariant: { inventoryItem: { id: v.id.endsWith('97441') ? 'lid' : 'scooper' } } }
    if (q.includes('metafieldsSet')) {
      const m = v.m[0]
      if ((state.ledgers[m.key]?.compareDigest ?? null) !== m.compareDigest) return { metafieldsSet: { metafields: [], userErrors: [{ message: 'stale' }] } }
      if (state.failAfterAdjust && !JSON.parse(m.value).pending) { state.failAfterAdjust = false; throw new Error('network') }
      state.ledgers[m.key] = { value: m.value, compareDigest: 'd' + ++state.digest }
      return { metafieldsSet: { metafields: [{ compareDigest: state.ledgers[m.key].compareDigest }], userErrors: [] } }
    }
    if (!state.keys.has(v.key)) {
      state.keys.add(v.key)
      const c = v.input.changes[0]; state.stock[c.inventoryItemId] += c.delta
      state.log.push(`${c.inventoryItemId} ${c.delta > 0 ? '+' : ''}${c.delta} ${v.input.reason} ${v.input.referenceDocumentUri}`)
    }
    return { inventoryAdjustQuantities: { userErrors: [] } }
  }
  return state
}
const send = (state, topic, base = PREVIEW, e = env, sign = 's') => {
  const body = JSON.stringify(topic === 'orders/edited' ? { order_edit: { order_id: 5 } } : topic === 'refunds/create' ? { order_id: 5 } : { id: 5 })
  return handleWebhook(new Request(base + '/api/gift-inventory', { method: 'POST', body, headers: { 'x-shopify-topic': topic, 'x-shopify-hmac-sha256': createHmac('sha256', sign).update(body).digest('base64') } }), e, async () => state.api)
}
const refund = (s, id, n, restockType, createdAt = '2026-11-28T10:00:00Z') => { s.order.refunds.push({ createdAt, refundLineItems: { nodes: [{ quantity: n, restockType, lineItem: { id } }] } }) }
const show = (name, s) => process.stdout.write('TABLE ' + `${name.padEnd(44)} lids ${s.stock.lid}  scoopers ${s.stock.scooper}\n`)
let t = 0
async function test(name, fn) { await fn(); t++ ; console.log('ok', name) }

const newShop = () => shop(S.variantsFor('localhost'))
const is = (s, lid, scooper) => assert.deepEqual(s.stock, { lid, scooper })
// Cancelling in Shopify records the refunded units as CANCEL (restocked) or NO_RESTOCK, or records nothing.
const cancel = async (s, restockType) => {
  s.order.cancelledAt = 'now'
  if (restockType) for (const l of s.order.lineItems.nodes) {
    const done = s.order.refunds.flatMap((r) => r.refundLineItems.nodes).filter((r) => r.lineItem.id === l.id).reduce((n, r) => n + r.quantity, 0)
    if (l.quantity > done) refund(s, l.id, l.quantity - done, restockType)
  }
  await send(s, 'orders/cancelled'); await send(s, 'refunds/create')
}

// "Cancel order, refund later, restock ticked", exactly as Shopify recorded order #1071: no refund, only the event.
const cancelRefundLater = async (s, restock) => {
  s.order.cancelledAt = '2026-11-28T21:39:13Z'
  s.order.events = { nodes: [{ createdAt: '2026-11-28T21:39:14Z', action: 'cancelled' }, ...(restock ? [{ createdAt: '2026-11-28T21:39:13Z', action: 'restock_line_items' }] : [])] }
  await send(s, 'orders/cancelled')
}
await test('cancel with restock, refund later (no refund record): gifts return; the later refund changes nothing', async () => {
  const s = newShop(); await send(s, 'orders/create'); await cancelRefundLater(s, true); show('cancel WITH restock, refund later', s); is(s, 100, 100)
  refund(s, 'a', 2, 'NO_RESTOCK', '2026-11-28T22:00:00Z'); refund(s, 'b', 2, 'NO_RESTOCK', '2026-11-28T22:00:00Z'); await send(s, 'refunds/create'); show('  then the money is refunded', s); is(s, 100, 100)
})
await test('refund-later cancel arriving only with the later refund webhook', async () => {
  const s = newShop(); await send(s, 'orders/create'); s.order.cancelledAt = '2026-11-28T21:39:13Z'; s.order.events = { nodes: [{ createdAt: '2026-11-28T21:39:13Z', action: 'restock_line_items' }] }
  refund(s, 'a', 2, 'NO_RESTOCK', '2026-11-28T22:00:00Z'); await send(s, 'refunds/create'); is(s, 100, 100)
})
await test('pods refunded without restock stay out even if the rest is cancelled with restock', async () => {
  const s = newShop(); await send(s, 'orders/create'); refund(s, 'b', 2, 'NO_RESTOCK'); await send(s, 'refunds/create'); await cancelRefundLater(s, true); show('2 powder kept, then cancel WITH restock', s); is(s, 99, 99)
})
await test('an older restock event does not count for a later cancel without restock', async () => {
  const s = newShop(); await send(s, 'orders/create'); refund(s, 'a', 1, 'RETURN'); await send(s, 'refunds/create'); is(s, 99, 99)
  s.order.cancelledAt = '2026-11-28T21:39:13Z'; s.order.events = { nodes: [{ createdAt: '2026-11-28T10:00:00Z', action: 'restock_line_items' }] }
  await send(s, 'orders/cancelled'); is(s, 99, 99)
})
await test('create, repeat, partial refunds, cancel without restock', async () => {
  const s = newShop()
  await send(s, 'orders/create'); show('create: 2 small + 2 powder', s); is(s, 98, 99)
  await send(s, 'orders/create'); is(s, 98, 99)
  refund(s, 'a', 1, 'RETURN'); await send(s, 'refunds/create'); show('refund 1 small, restocked (3 pods left)', s); is(s, 99, 99)
  refund(s, 'b', 2, 'NO_RESTOCK'); await send(s, 'refunds/create'); show('refund 2 powder, NOT restocked', s); is(s, 99, 99)
  await cancel(s, 'NO_RESTOCK'); show('cancel the rest, NOT restocked', s); is(s, 99, 99)
  console.log(s.log.join('\n'))
})
await test('cancel with restock returns everything', async () => {
  const s = newShop(); await send(s, 'orders/create'); await cancel(s, 'CANCEL'); show('new order, cancel WITH restock', s); is(s, 100, 100)
})
await test('cancel without restock returns nothing', async () => {
  for (const type of ['NO_RESTOCK', null]) {
    const s = newShop(); await send(s, 'orders/create'); await cancel(s, type); show(`new order, cancel, NOT restocked${type ? '' : ', no refund'}`, s); is(s, 98, 99)
  }
})
await test('powder pods restocked: the scooper comes back only with the last one', async () => {
  const s = newShop(); await send(s, 'orders/create')
  refund(s, 'b', 1, 'RETURN'); await send(s, 'refunds/create'); show('new order, restock 1 powder', s); is(s, 99, 99)
  refund(s, 'b', 1, 'RETURN'); await send(s, 'refunds/create'); show('  then restock the other powder', s); is(s, 99, 100)
})
await test('cancelled with restock before the first webhook arrives: nothing moves', async () => {
  const s = newShop(); await cancel(s, 'CANCEL'); await send(s, 'orders/create'); is(s, 100, 100); assert.equal(s.log.length, 0)
})
await test('simultaneous webhooks count once', async () => {
  const s = shop(S.variantsFor('localhost'))
  const r = await Promise.all([send(s, 'orders/create'), send(s, 'orders/create')])
  for (const x of r) if (x.status !== 200) await send(s, 'orders/create')
  assert.deepEqual(s.stock, { lid: 98, scooper: 99 })
})
await test('crash after the stock moved: the retry does not move it again', async () => {
  const s = shop(S.variantsFor('localhost')); s.failAfterAdjust = true
  assert.equal((await send(s, 'orders/create')).status, 500); assert.equal((await send(s, 'orders/create')).status, 200)
  assert.deepEqual(s.stock, { lid: 98, scooper: 99 })
})
await test('live: off unless GIFT_INVENTORY=on, skips draft orders and TEST pods', async () => {
  const on = { ...env, GIFT_INVENTORY: 'on' }
  const live = S.variantsFor('pilrsystems.com'), testPods = S.variantsFor('localhost')
  for (const [s, e, moved] of [[shop(live), env, false], [shop(live, { sourceName: 'shopify_draft_order' }), on, false], [shop(live, { customAttributes: [] }), on, false], [shop(testPods), on, false], [shop(live), on, true]]) {
    await send(s, 'orders/create', LIVE, e); assert.equal(s.stock.lid, moved ? 98 : 100)
  }
  const s = shop(live); await send(s, 'orders/create', PREVIEW); assert.equal(s.stock.lid, 100)
})
await test('preview: real orders (draft or Shopify checkout) are never written to', async () => {
  const live = S.variantsFor('pilrsystems.com'), testPods = S.variantsFor('localhost')
  const mixed = shop(testPods); mixed.order.lineItems.nodes.push({ id: 'z', quantity: 1, variant: { id: 'gid://shopify/ProductVariant/' + live['pill-pod'] } })
  for (const s of [shop(live), shop(live, { sourceName: 'shopify_draft_order' }), mixed]) {
    for (const topic of ['orders/create', 'orders/cancelled', 'orders/edited', 'refunds/create']) await send(s, topic)
    assert.equal(s.log.length, 0); assert.deepEqual(s.ledgers, {})
  }
})
await test('a test order seen by the live site later moves no real stock, and the reverse', async () => {
  const on = { ...env, GIFT_INVENTORY: 'on' }
  for (const [variants, first, second] of [[S.variantsFor('localhost'), PREVIEW, LIVE], [S.variantsFor('pilrsystems.com'), LIVE, PREVIEW]]) {
    const s = shop(variants); await send(s, 'orders/create', first, on); const moved = s.log.length
    s.order.cancelledAt = 'now'; await send(s, 'orders/cancelled', second, on); await send(s, 'refunds/create', second, on)
    assert.equal(s.log.length, moved)
  }
})
await test('bad signature refused', async () => {
  const s = shop(S.variantsFor('localhost'))
  assert.equal((await send(s, 'orders/create', PREVIEW, env, 'wrong')).status, 401); assert.equal(s.log.length, 0)
})
// ── orders that carry their gifts as lines ──
function giftOrder(pods, lids, scoopers, extra = {}) {
  const V = S.variantsFor('pilrsystems.com'), s = shop(V, extra)
  const gift = (id, kind, real, n) => ({ id, quantity: n, currentQuantity: n, variant: { id: 'gid://shopify/ProductVariant/' + real }, lineItemGroup: { variantId: 'gid://shopify/ProductVariant/' + S.GIFT_VARIANTS[kind] } })
  s.order.lineItems.nodes = [
    ...(pods ? [{ id: 'p', quantity: pods, currentQuantity: pods, variant: { id: 'gid://shopify/ProductVariant/' + V['powder-pod'] } }] : []),
    ...(lids ? [gift('l', 'lid', V['single-lid'], lids)] : []), ...(scoopers ? [gift('s', 'scooper', V['travel-scooper'], scoopers)] : []),
  ]
  s.tags = []; s.holds = []
  const base = s.api
  s.api = async (q, v) => {
    if (q.includes('tagsAdd')) { s.tags.push(...v.tags); s.order.tags = [...s.tags]; return { tagsAdd: { userErrors: [] } } }
    if (q.includes('query Holds')) { if (s.denied) throw new Error('Shopify: ACCESS_DENIED'); return { order: { fulfillmentOrders: { nodes: [{ id: 'f1', status: 'OPEN' }] } } } }
    if (q.includes('fulfillmentOrderHold')) { s.holds.push(v.id); return { fulfillmentOrderHold: { userErrors: [] } } }
    return base(q, v)
  }
  return s
}
const live = { ...env, GIFT_INVENTORY: 'on' }
await test('gift lines: allowed number moves no stock, no tag, no hold', async () => {
  for (const [pods, lids, scoopers] of [[1, 1, 1], [3, 1, 1], [4, 2, 1], [7, 3, 1]]) {
    const s = giftOrder(pods, lids, scoopers)
    for (const topic of ['orders/create', 'orders/cancelled', 'refunds/create']) await send(s, topic, LIVE, live)
    is(s, 100, 100); assert.deepEqual([s.tags, s.holds], [[], []])
  }
})
await test('gift lines: too many gifts, or gifts without pods, are tagged and held once', async () => {
  for (const [pods, lids, scoopers] of [[3, 2, 1], [1, 1, 2], [0, 1, 0], [0, 0, 1]]) {
    const s = giftOrder(pods, lids, scoopers)
    await send(s, 'orders/create', LIVE, live); await send(s, 'orders/edited', LIVE, live)
    is(s, 100, 100); assert.deepEqual([s.tags, s.holds], [['gift-over-limit', 'gift-held'], ['f1']])
  }
})
await test('gift lines: without the hold permission the order is still tagged and the webhook succeeds', async () => {
  const s = giftOrder(1, 5, 1); s.denied = true
  const res = await send(s, 'orders/create', LIVE, live)
  assert.equal(res.status, 200); assert.deepEqual(s.tags, ['gift-over-limit', 'gift-hold-failed'])
})

console.log(t, 'tests passed')
