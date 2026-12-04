// GET /api/checkout-config -> where the buyer came from, for the cart attributes.
import { attributionAttributes } from '../../netlify/functions/attribution.mjs'

export async function onRequest({ request }) {
  return new Response(JSON.stringify({ attributes: attributionAttributes(request.headers.get('cookie')) }), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}
