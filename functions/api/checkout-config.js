// GET /api/checkout-config -> which checkout the site uses, plus where the buyer came from (for the cart attributes).
// ROLLBACK: set CHECKOUT_MODE=draft in Cloudflare (Settings > Variables and Secrets) and redeploy. The cart then uses
// the draft-order checkout (/api/checkout), at the same prices. Remove the variable to go back to Shopify's checkout.
import { attributionAttributes } from '../../netlify/functions/attribution.mjs'

export async function onRequest({ request, env }) {
  const mode = String(env.CHECKOUT_MODE || '').trim().toLowerCase() === 'draft' ? 'draft' : 'storefront'
  return new Response(JSON.stringify({ mode, attributes: attributionAttributes(request.headers.get('cookie')) }), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}
