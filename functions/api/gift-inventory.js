// POST /api/gift-inventory: Shopify's order webhooks. The logic is in netlify/functions/gift-inventory.mjs.
import { handleWebhook } from '../../netlify/functions/gift-inventory.mjs'

export const onRequest = ({ request, env }) => handleWebhook(request, env)
