// Read-only check: the lids and scoopers each order SHOULD have used (minus restocks) against what Shopify's
// inventory history says actually moved. It only reads the two files given to it; it cannot change anything.
//
//   node scripts/reconcile-gifts.mjs data.json            live orders
//   node scripts/reconcile-gifts.mjs data.json --test     preview TEST orders
//
// data.json: { "orders": [...], "rows": [...] }, from these two read-only queries (Admin GraphQL, then ShopifyQL):
//   orders(first: 100, query: "created_at:>='<switch time, ISO>'") { pageInfo { hasNextPage endCursor }   <- read every page
//     nodes { name sourceName cancelledAt events(first: 100, reverse: true) { nodes { createdAt ... on BasicEvent { action } } }
//             customAttributes { key value } lineItems(first: 100) { nodes { id quantity variant { id } } }
//             refunds(first: 50) { createdAt refundLineItems(first: 100) { nodes { quantity restockType lineItem { id } } } } } }
//   FROM inventory_adjustment_history SHOW inventory_adjustment_change WHERE inventory_state = 'available'
//     AND inventory_app_name = 'Pilr Review Discount' GROUP BY reference_document_uri, inventory_item_id
//     SINCE <switch date> UNTIL today ORDER BY reference_document_uri LIMIT 1000        <- rows, as returned
import { readFileSync } from 'node:fs'
import { podsOnOrder, isEligible } from '../netlify/functions/gift-inventory.mjs'

const ITEMS = {
  live: { lid: '53874777915617', scooper: '53874765365473' },
  test: { lid: '53975823122657', scooper: '53975823220961' },
}

export function reconcile(orders, rows, isTest) {
  const S = globalThis.PilrStorefront, P = globalThis.PilrPricing
  const variants = S.variantsFor(isTest ? 'localhost' : 'pilrsystems.com')
  const items = ITEMS[isTest ? 'test' : 'live']
  const used = {}   // order number -> { lid, scooper } actually taken from stock
  for (const [uri, item, change] of rows) {
    const m = /^gid:\/\/pilr-free-gift\/Order\/(\d+)$/.exec(uri || '')
    const key = Object.keys(items).find((k) => items[k] === String(item))
    if (!m || !key) continue
    used[m[1]] = used[m[1]] || { lid: 0, scooper: 0 }
    used[m[1]][key] -= Number(change)
  }
  const result = orders.filter((o) => isEligible(o, variants, isTest)).map((o) => {
    const number = o.name.replace(/\D/g, '')
    const expected = P.gifts(podsOnOrder(o, variants))
    const actual = used[number] || { lid: 0, scooper: 0 }
    delete used[number]
    return { order: o.name, expected, actual, ok: expected.lid === actual.lid && expected.scooper === actual.scooper }
  })
  // stock moved for something that is not one of these orders
  for (const [number, actual] of Object.entries(used)) if (actual.lid || actual.scooper) result.push({ order: '#' + number, expected: null, actual, ok: false })
  return result
}

if (process.argv[2]) {
  const data = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  const result = reconcile(data.orders, data.rows, process.argv.includes('--test'))
  const show = (g) => (g ? `${g.lid} lid / ${g.scooper} scoop` : 'no matching order')
  for (const r of result) console.log(`${r.ok ? 'ok      ' : 'MISMATCH'} ${r.order}  should have used ${show(r.expected)}, actually ${show(r.actual)}`)
  console.log(`${result.length} orders, ${result.filter((r) => !r.ok).length} mismatched`)
}
