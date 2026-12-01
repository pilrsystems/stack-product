// The Guides section. While partials/guides.json says "published": false, the guides are drafts:
// they are built for local dev and Cloudflare branch previews only. On the live branch they are not
// built, linked or listed in the sitemap.
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const read = (root) => JSON.parse(readFileSync(resolve(root, 'partials/guides.json'), 'utf8'))

export function guidesIncluded(root, command) {
  const g = read(root)
  const branch = process.env.CF_PAGES_BRANCH
  return g.published || command === 'serve' || Boolean(branch && branch !== g.liveBranch) || process.env.GUIDES_PREVIEW === '1'
}

export function guideInputs(root) {
  return Object.fromEntries([
    ['guides', resolve(root, 'guides.html')],
    ...read(root).articles.map((a) => ['guide-' + a.slug, resolve(root, 'guides', a.slug + '.html')]),
  ])
}

// Fills <!--@guides footer--> (in the footer) and <!--@guides related PRODUCT--> (on product pages),
// and keeps drafts out of search results.
export function guides(root, html, included, path) {
  const g = read(root)
  const link = (slug, text) => {
    const a = g.articles.find((x) => x.slug === slug)
    return `<li><a href="/guides/${slug}">${(text || a.title).replace(/&/g, '&amp;')}</a></li>`
  }
  let out = html.replace('<!--@guides footer-->', () => !included ? '' :
    `<div class="footer-col footer-col--guides"><h4>Guides</h4><ul><li><a href="/guides">All Guides</a></li>${g.articles.map((a) => link(a.slug, a.short)).join('')}</ul></div>`)
  out = out.replace(/<!--@guides related ([\w-]+)-->/g, (_, id) => !included || !g.related[id] ? '' :
    `<section class="related-guides" aria-labelledby="related-guides-title"><h2 id="related-guides-title">Related guides</h2><ul>${g.related[id].map((s) => link(s)).join('')}</ul></section>`)
  const isGuide = /(^|\/)guides(\.html$|\/[^/]+\.html$)/.test(path)
  if (isGuide && !g.published) out = out.replace('</head>', '  <meta name="robots" content="noindex" />\n</head>')
  return out
}

// After the build: add the guides to the sitemap and llms.txt.
export function listGuides(root, included) {
  if (!included) return
  const g = read(root)
  const sitemap = resolve(root, 'dist/sitemap.xml')
  if (existsSync(sitemap)) {
    const urls = ['/guides', ...g.articles.map((a) => '/guides/' + a.slug)]
      .map((u) => `  <url><loc>https://pilrsystems.com${u}</loc></url>\n`).join('')
    writeFileSync(sitemap, readFileSync(sitemap, 'utf8').replace('</urlset>', urls + '</urlset>'))
  }
  const llms = resolve(root, 'dist/llms.txt')
  if (existsSync(llms)) {
    writeFileSync(llms, readFileSync(llms, 'utf8') + '\n## Guides\n\n' +
      g.articles.map((a) => `- [${a.title}](https://pilrsystems.com/guides/${a.slug})`).join('\n') + '\n')
  }
}
