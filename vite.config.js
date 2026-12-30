import { defineConfig } from 'vite'
import { resolve, relative } from 'path'
import { readFileSync, readdirSync, existsSync, mkdirSync, copyFileSync } from 'fs'
import { dirname } from 'path'
import { transformSync } from 'esbuild'
import { productSchema } from './site-build/product-schema.js'
import { sizeGuide } from './site-build/size-guide.js'
import { guides, guideInputs, guidesIncluded, listGuides } from './site-build/guides.js'
import { RATES, RATES_UPDATED, COUNTRIES, currencyForCountry } from './netlify/functions/currency.mjs'
import './public/pilr-pricing.js'   // globalThis.PilrPricing: product prices, tiers and the shipping value

// Shared page sections. A page writes
//   <!--@include partials/compare.html-->
// or, with values for {{placeholders}} inside the partial,
//   <!--@include partials/tsa.html name="Powder Pod" volume="180.6 mL"-->
// and the file's contents are dropped in at that spot. Edit the file in
// partials/ and every page that includes it changes. Works in the dev server
// (a change to a partial reloads the page) and in `vite build`.

// Numbers for the "Your pre-order includes" box and the pre-order button label. Written in pages/partials as
// {{pi.pods3Retail}}, {{pi.totalValue}} ... Prices, the scooper's value and the shipping value come from
// public/pilr-pricing.js; partials/preorder-pricing.json says which pods each page sells.
// Total value = pods retail + scooper + shipping; code price = pod price minus the code's percent.
const money = (n) => '$' + (Number.isInteger(Math.round(n * 100) / 100) ? String(Math.round(n * 100) / 100) : n.toFixed(2))
function PRE_ORDER_PRICES(product = 'full-stack') {
  const p = JSON.parse(readFileSync(resolve(__dirname, 'partials/preorder-pricing.json'), 'utf8'))
  const item = p.products[product] || p.products['full-stack']
  const P = globalThis.PilrPricing
  const pods = P.pods(item.pods)                       // .list = undiscounted, .total = with the pod tier
  const scooperValue = P.USD.scooper, shippingValue = P.SHIPPING_VALUE
  const total = pods.list + (item.scooper === false ? 0 : scooperValue) + shippingValue
  const code = pods.total * (1 - p.codePercent / 100)
  return {
    pods3Retail: money(pods.list),
    pods3Price: money(pods.total),
    scooperValue: money(scooperValue),
    shippingValue: money(shippingValue),
    totalValue: money(total),
    codePrice: money(code),
    savePercent: String(Math.round((1 - code / total) * 100)),
    codePercent: String(p.codePercent),
    heading: item.heading || 'Your pre-order offer',
    shippingNum: String(shippingValue),
    scooperNum: String(scooperValue),
    percentNum: String(p.codePercent),
    shipDate: p.shipDate,
    shipDateShort: String(p.shipDate).replace(/^(\w{3})\w*/, (m, a) => a.charAt(0).toUpperCase() + a.slice(1).toLowerCase() + '.'),   // 'January 25' -> 'Jan. 25' (phone wording)
    codeLimit: p.codeLimit,
    saveAmount: money(total - code),
    // Outside the US there is no free-shipping value, so the total value and the saving leave the shipping out.
    totalValueIntl: money(total - shippingValue),
    saveAmountIntl: money(total - shippingValue - code),
  }
}

const INCLUDE = /<!--@include\s+(\S+?)((?:\s+\w+="[^"]*")*)\s*-->/g
function htmlPartials(includeGuides) {
  const dir = resolve(__dirname, 'partials')
  return {
    name: 'html-partials',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        let page = html.replace(INCLUDE, (_, file, attrs) => {
          let text = readFileSync(resolve(__dirname, file), 'utf8')
          let product = 'full-stack'
          for (const m of attrs.matchAll(/(\w+)="([^"]*)"/g)) {
            text = text.split('{{' + m[1] + '}}').join(m[2])
            if (m[1] === 'product') product = m[2]
          }
          const cfg = (JSON.parse(readFileSync(resolve(__dirname, 'partials/preorder-pricing.json'), 'utf8')).products[product] || {})
          const hasGift = cfg.scooper !== false
          const giftDynamic = cfg.scooper === 'dynamic'
          text = text.split('{{dynAttr}}').join(cfg.dynamic ? ' data-pi-dynamic' : '')
          const showSummary = cfg.summary !== false
          const headingPill = cfg.headingPill !== false
          // the green pill is either the heading (pods) or sits at the left of the price line (Full Stack)
          text = headingPill
            ? text.replace(/[ \t]*<!--if:linepill-->[\s\S]*?<!--endif:linepill-->\n?/g, '').split('{{headClass}}').join(' pi-heading--pill')
            : text.replace(/<!--(?:end)?if:linepill-->\n?/g, '').split('{{headClass}}').join('')
          // single-pod pages: no price line under the box (the green pill at the top is their only headline)
          text = showSummary
            ? text.replace(/<!--(?:end)?if:line-->\n?/g, '')
            : text.replace(/[ \t]*<!--if:line-->[\s\S]*?<!--endif:line-->\n?/g, '')
          // pages without the free-scooper gift drop the block between <!--if:gift--> and <!--endif:gift-->
          text = hasGift ? text.replace(/<!--(?:end)?if:gift-->\n?/g, '').replace('<div class="pi-gift">', giftDynamic ? '<div class="pi-gift" hidden>' : '<div class="pi-gift">') : text.replace(/[ \t]*<!--if:gift-->[\s\S]*?<!--endif:gift-->\n?/g, '')
          // {{pi.*}} numbers for the product named in the include (default: Full Stack)
          text = text.replace(/\{\{pi\.(\w+)\}\}/g, (all, key) => (PRE_ORDER_PRICES(product)[key] ?? all))
          return text
        }).replace(/\{\{pi\.(\w+)\}\}/g, (all, key) => (PRE_ORDER_PRICES()[key] ?? all))
        page = page.replace(/<!--@product-schema ([\w-]+)-->/g, (_, id) => productSchema(__dirname, id))
        if (page.includes('<!--@size-guide')) page = sizeGuide(page)
        page = guides(__dirname, page, includeGuides, ctx.filename)
        // The pre-order banner pushes the header and page down. The class that makes that room is set here, in the
        // HTML itself: added later by script, it moved the whole page after it had appeared (layout shift).
        if (!page.includes('class="preorder-bar"')) return page
        return page.replace(/<body\b([^>]*)>/, (_, a) => /\sclass="/.test(a)
          ? '<body' + a.replace(/\sclass="/, ' class="has-preorder-bar ') + '>'
          : '<body class="has-preorder-bar"' + a + '>')
      },
    },
    configureServer(server) {
      server.watcher.add(dir)
      server.watcher.on('change', (f) => {
        if (f.startsWith(dir)) server.ws.send({ type: 'full-reload' })
      })
    },
  }
}


// Puts src/attribution.js (saves where the visitor came from) INLINE at the very top of the <head> of every page, so it
// runs before anything else can fail or be slow, and a new page cannot miss it. Also adds public/pilr-source.js, which
// turns it into the order label at checkout. Read on every page build so editing the file needs no restart.
function attributionScript() {
  return {
    name: 'attribution-script',
    transformIndexHtml: {
      order: 'pre',
      handler: () => {
        const code = transformSync(readFileSync(resolve(__dirname, 'src/attribution.js'), 'utf8'), { minify: true, target: 'es2018' }).code.trim()
        return [
          { tag: 'script', children: code, injectTo: 'head-prepend' },
          { tag: 'script', attrs: { src: '/pilr-source.js?v=20261222b', defer: true }, injectTo: 'head' },
        ]
      },
    },
  }
}

// Triple Whale pixel: partials/triple-whale.html goes into the <head> of every page exactly as Triple Whale gave it
// (no include placeholders, no minifying, so do not reformat that file). 'post' so Vite never rewrites it.
function tripleWhale() {
  return {
    name: 'triple-whale',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => {
        const snippet = readFileSync(resolve(__dirname, 'partials/triple-whale.html'), 'utf8')
        return html.replace('</head>', () => snippet + '</head>')   // a function, so "$" in the snippet stays as it is
      },
    },
  }
}

// Images that are only named inside JavaScript (the home page hero slides, videos, posters) are
// not seen by Vite's build, so they were missing from the live site. After the build, this copies
// every images/... file that a page or script mentions into dist at the same path (also the 2nd, 3rd... file of a srcset list).
const IMAGE_REF = /['"(=,]\s*((?:\.\/)?images\/[^'"()<>]+?\.(?:png|jpe?g|webp|svg|gif|mp4|webm|mov))/gi
function copyReferencedImages() {
  return {
    name: 'copy-referenced-images',
    apply: 'build',
    closeBundle() {
      const sources = []
      for (const dir of ['.', 'src', 'public']) {
        const abs = resolve(__dirname, dir)
        if (!existsSync(abs)) continue
        for (const f of readdirSync(abs)) if (/\.(html|js)$/.test(f)) sources.push(resolve(abs, f))
      }
      const seen = new Set()
      for (const file of sources) {
        const text = readFileSync(file, 'utf8')
        for (const m of text.matchAll(IMAGE_REF)) {
          let rel
          try { rel = decodeURIComponent(m[1]).replace(/^\.\//, '') } catch (_) { continue }
          if (seen.has(rel)) continue
          seen.add(rel)
          const from = resolve(__dirname, rel)
          const to = resolve(__dirname, 'dist', rel)
          if (!existsSync(from)) continue
          mkdirSync(dirname(to), { recursive: true })
          copyFileSync(from, to)
        }
      }
      // The original pictures that were replaced by smaller WebP files stay at their old addresses:
      // carts saved in visitors' browsers, share tags, structured data and old emails still use them.
      for (const rel of JSON.parse(readFileSync(resolve(__dirname, 'site-build/legacy-images.json'), 'utf8'))) {
        const to = resolve(__dirname, 'dist', rel)
        mkdirSync(dirname(to), { recursive: true })
        copyFileSync(resolve(__dirname, rel), to)
      }
    },
  }
}

// The unlock popup (src/unlock-popup.js): which pages get it. Guide articles are included too.
const POPUP_PAGES = ['index', 'shop', 'catalog', 'full-stack', 'powder-pod', 'large-pill-pod', 'small-pill-pod', 'travel-scooper', 'single-lid', 'build-your-system', 'about', 'why-pilr', 'guides']
function unlockPopup() {
  return {
    name: 'unlock-popup',
    transformIndexHtml: {
      order: 'pre',
      handler: (html, ctx) => {
        const page = relative(__dirname, ctx.filename).replace(/\\/g, '/').replace(/\.html$/, '')
        if (!POPUP_PAGES.includes(page) && !page.startsWith('guides/')) return
        return [{ tag: 'script', attrs: { type: 'module', src: '/src/unlock-popup.js' }, injectTo: 'body' }]
      },
    },
  }
}

// Local stand-in for the Cloudflare /api/geo function: /api/geo?country=CA pretends the visitor is in Canada (default US).
function devGeo() {
  return {
    name: 'dev-geo',
    configureServer(server) {
      // Local stand-in for /api/prices: only a few of Shopify's real CAD prices (seen in a test order); the rest fall back to the rates table.
      server.middlewares.use('/api/prices', (req, res) => {
        const c = (new URL(req.url, 'http://x').searchParams.get('country') || '').toUpperCase()
        res.setHeader('Content-Type', 'application/json')
        if (c !== 'CA') { res.statusCode = 502; return res.end('{}') }   // only Canada has Shopify's real numbers here; others use the rates fallback
        res.end(JSON.stringify({ currency: 'CAD', prices: { 'pill-pod': 35, 'hybrid-pod': 41, 'powder-pod': 47, 'classic-stack': 99 } }))
      })
      server.middlewares.use('/api/geo', (req, res) => {
        const country = (new URL(req.url, 'http://x').searchParams.get('country') || 'US').toUpperCase()
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ country, currency: currencyForCountry(country), rates: RATES, updated: RATES_UPDATED, countries: COUNTRIES }))
      })
    },
  }
}

// Adds the guides to the sitemap and llms.txt once public/ has been copied into dist.
function guidePages(included) {
  return { name: 'guide-pages', apply: 'build', closeBundle: () => listGuides(__dirname, included) }
}

export default defineConfig(({ command }) => {
const includeGuides = guidesIncluded(__dirname, command)
return {
  base: '/',
  plugins: [htmlPartials(includeGuides), attributionScript(), tripleWhale(), unlockPopup(), copyReferencedImages(), guidePages(includeGuides), devGeo()],
  server: {
    allowedHosts: true,
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        catalog: resolve(__dirname, 'catalog.html'),
        about: resolve(__dirname, 'about.html'),
        builder: resolve(__dirname, 'stack-builder.html'),
        system: resolve(__dirname, 'build-your-system.html'),
        privacy: resolve(__dirname, 'privacy-policy.html'),
        terms: resolve(__dirname, 'terms-of-service.html'),
        classicStack: resolve(__dirname, 'full-stack.html'),
        powderPod: resolve(__dirname, 'powder-pod.html'),
        hybridPod: resolve(__dirname, 'large-pill-pod.html'),
        pillPod: resolve(__dirname, 'small-pill-pod.html'),
        travelScooper: resolve(__dirname, 'travel-scooper.html'),
        singleLid: resolve(__dirname, 'single-lid.html'),
        whyPilr: resolve(__dirname, 'why-pilr.html'),
        stack: resolve(__dirname, 'stack.html'),
        claim: resolve(__dirname, 'claim.html'),
        routineProblem: resolve(__dirname, 'the-routine-problem.html'),
        sizeGuide: resolve(__dirname, 'size-guide.html'),
        earlyAccess: resolve(__dirname, 'early-access.html'),
        shippingInfo: resolve(__dirname, 'shipping-information.html'),
        returnsExchanges: resolve(__dirname, 'returns-exchanges.html'),
        preorderRefund: resolve(__dirname, 'pre-order-refund-policy.html'),
        contactUs: resolve(__dirname, 'contact-us.html'),
        tellUs: resolve(__dirname, 'tell-us.html'),
        faq: resolve(__dirname, 'faq.html'),
        cart: resolve(__dirname, 'cart.html'),
        shop: resolve(__dirname, 'shop.html'),
        notFound: resolve(__dirname, '404.html'),
        ...(includeGuides ? guideInputs(__dirname) : {}),
      },
    },
  },
}
})
