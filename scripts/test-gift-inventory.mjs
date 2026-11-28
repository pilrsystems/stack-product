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
  const line = (id, pod, n) => ({ id, quantity: n, currentQuantity: n, variant: { id: 'gid://shopify/ProductVariant/' + variants[pod] } })
  const state = { stock: { lid: 100, scooper: 100 }, log: [], keys: new Set(), digest: 0, failAfterAdjust: false,
    order: { id: 'gid://shopify/Order/5', name: '#1070', cancelledAt: null, sourceName: 'web', customAttributes: [{ key: 'preorder', value: 'yes' }], ledger: null,
      lineItems: { nodes: [line('a', 'pill-pod', 2), line('b', 'powder-pod', 2)] }, refunds: [], ...extra } }
  state.api = async (q, v) => {
    await null
    if (q.includes('GiftOrder')) return { order: structuredClone(state.order) }
    if (q.includes('productVariants(')) return { productVariants: { nodes: [{ sku: v.q.slice(4), inventoryItem: { id: v.q.includes('LID') ? 'lid' : 'scooper' } }] } }
    if (q.includes('productVariant(')) return { productVariant: { inventoryItem: { id: v.id.endsWith('97441') ? 'lid' : 'scooper' } } }
    if (q.includes('metafieldsSet')) {
      const m = v.m[0]
      if ((state.order.ledger?.compareDigest ?? null) !== m.compareDigest) return { metafieldsSet: { metafields: [], userErrors: [{ message: 'stale' }] } }
      if (state.failAfterAdjust && !JSON.parse(m.value).pending) { state.failAfterAdjust = false; throw new Error('network') }
      state.order.ledger = { value: m.value, compareDigest: 'd' + ++state.digest }
      return { metafieldsSet: { metafields: [{ compareDigest: state.order.ledger.compareDigest }], userErrors: [] } }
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
const refund = (s, id, n, restockType) => { s.order.refunds.push({ refundLineItems: { nodes: [{ quantity: n, restockType, lineItem: { id } }] } }); s.order.lineItems.nodes.find((l) => l.id === id).currentQuantity -= n }
const show = (name, s) => console.log(`${name.padEnd(44)} lids ${s.stock.lid}  scoopers ${s.stock.scooper}`)
let t = 0
async function test(name, fn) { await fn(); t++ ; console.log('ok', name) }

await test('create, repeat, partial refunds, cancel', async () => {
  const s = shop(S.variantsFor('x.stack-product-dpu.pages.dev'))
  await send(s, 'orders/create'); show('create 2 small + 2 powder', s); assert.deepEqual(s.stock, { lid: 98, scooper: 99 })
  await send(s, 'orders/create'); assert.deepEqual(s.stock, { lid: 98, scooper: 99 })
  refund(s, 'a', 1, 'RETURN'); await send(s, 'refunds/create'); show('refund 1 small, restocked (3 pods)', s); assert.deepEqual(s.stock, { lid: 99, scooper: 99 })
  refund(s, 'b', 2, 'NO_RESTOCK'); await send(s, 'refunds/create'); show('refund 2 powder, NOT restocked', s); assert.deepEqual(s.stock, { lid: 99, scooper: 99 })
  s.order.cancelledAt = 'now'; await send(s, 'orders/cancelled'); show('cancel (the 2 unrestocked pods keep gifts)', s); assert.deepEqual(s.stock, { lid: 99, scooper: 99 })
  console.log(s.log.join('\n'))
})
await test('plain cancel returns everything', async () => {
  const s = shop(S.variantsFor('localhost'))
  await send(s, 'orders/create'); s.order.cancelledAt = 'now'; await send(s, 'orders/cancelled'); await send(s, 'refunds/create'); assert.deepEqual(s.stock, { lid: 100, scooper: 100 })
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
await test('bad signature refused', async () => {
  const s = shop(S.variantsFor('localhost'))
  assert.equal((await send(s, 'orders/create', PREVIEW, env, 'wrong')).status, 401); assert.equal(s.log.length, 0)
})
console.log(t, 'tests passed')
