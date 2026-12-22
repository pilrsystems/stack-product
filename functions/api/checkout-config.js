// GET /api/checkout-config -> where the buyer came from. FALLBACK ONLY: checkout reads the browser's own copy first
// (public/pilr-source.js) and asks here, for about one second at most, only when the browser has nothing.
import { attributionAttributes, attributionSource } from '../../netlify/functions/attribution.mjs'

export async function onRequest({ request }) {
  const cookie = request.headers.get('cookie')
  return new Response(JSON.stringify({ attributes: attributionAttributes(cookie), src: attributionSource(cookie) }), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}
