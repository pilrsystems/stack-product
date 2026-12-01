// Writes the Size Guide's numbers into size-guide.html when the site is built, so they are real
// text that search engines and AI tools can read without running scripts.
// The numbers stay in src/size-guide-data.js (also used by Build Your System): edit them there.
import data from '../src/size-guide-data.js'

const PODS = ['small', 'big', 'powder']
const PILL_PODS = ['small', 'big']
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// The same pictures and hover effect as the Shop all product cards; each links to its product page.
const CARDS = {
  small:  { href: '/small-pill-pod', sm: true,  img: 'images/lifestyle_section/Small Pill Pod Card 2-r2.webp', size: [480, 508], hoverSize: [1400, 1400], transform: 'translateY(10px) scale(0.74)',     hover: 'images/lifestyle_section/Small Pill Pod Hover Cutout.webp' },
  big:    { href: '/large-pill-pod', sm: true,  img: 'images/lifestyle_section/Large Pill Pod Card 2-r2.webp', size: [480, 559], hoverSize: [1400, 1335], transform: 'translate(2px, 8px) scale(0.844)', hover: 'images/lifestyle_section/Large Pill Pod Hover Cutout-r.webp' },
  powder: { href: '/powder-pod', sm: false, id: 'section-single-pods', img: 'images/lifestyle_section/Powder Pod Card-r2.webp', size: [480, 602], hoverSize: [1299, 1400], transform: 'translate(3px, 5px) scale(0.795)', hover: 'images/lifestyle_section/Powder Pod Hover Cutout-r.webp' },
}

function specs() {
  const row = (label, value) => `<div class="sg-spec-row"><span>${label}</span><span>${value}</span></div>`
  return PODS.map((pod) => {
    const d = data[pod]
    const c = CARDS[pod]
    return `<div class="sg-spec-col">
        <a class="sg-spec-link shop-card"${c.id ? ` id="${c.id}"` : ''} href="${c.href}">
          <div class="sg-spec-photo shop-card-img${c.sm ? ' shop-card-img--sm' : ''}">
            <img width="${c.size[0]}" height="${c.size[1]}" src="${c.img}" alt="pilr ${esc(d.name)}" style="transform: ${c.transform};">
            <img width="${c.hoverSize[0]}" height="${c.hoverSize[1]}" class="shop-card-img-hover shop-card-img-hover--cutout" src="${c.hover}" alt="" loading="lazy" decoding="async">
          </div>
          <h2 class="sg-spec-name">${esc(d.name)}</h2>
        </a>
        ${row('Compartments', esc(d.specs.compartments))}
        ${row('Internal volume', esc(d.specs.internalVolume).replace(/\s*(\([^)]*mL\))$/, '<span class="sg-ml"> $1</span>'))}
        ${row('Height × width', esc(d.specs.heightWidth).replace(/\s*(\([^)]*cm\))$/, '<span class="sg-cm"> $1</span>'))}
      </div>`
  }).join('\n      ')
}

// Servings per pod for a pill row: pills per compartment divided by the pills in one serving
// ("2 softgels" -> 2). No tested count, no number.
function servingsFor(row) {
  const estimate = /^~/.test(String(row.count))
  const pills = parseInt(String(row.count).replace(/^~\s*/, ''), 10)
  const per = parseInt(row.form, 10)
  return Number.isFinite(pills) && Number.isFinite(per) && per > 0 ? (estimate ? '~ ' : '') + Math.floor(pills / per) : '—'
}

function tables() {
  return PODS.map((pod) => {
    const d = data[pod]
    const pills = d.countUnit === 'pills'
    const columns = pills ? d.columns.concat(['Servings']) : d.columns
    const layout = pills ? 'sg-4col' : 'sg-3col'
    // The "featured" supplements show first and by default; the rest appear when a search matches them.
    const featured = d.featured || []
    const ordered = featured.map((n) => d.supplements.find((r) => r.name === n)).filter(Boolean)
    const rows = ordered.concat(d.supplements.filter((r) => !featured.includes(r.name)))
    const body = rows.map((r) => {
      const extra = d.featured && !featured.includes(r.name) ? ' data-extra hidden' : ''
      return `<tr class="sg-row" data-name="${esc(r.name.toLowerCase())}"${extra}><th scope="row" class="sg-row-name">${esc(r.name)}</th><td>${esc(r.form)}</td><td class="sg-row-count">${esc(r.count)}</td>${pills ? `<td class="sg-row-servings">${servingsFor(r)}</td>` : ''}</tr>`
    }).join('\n            ')
    return `<div class="sg-pod-table" data-pod="${pod}" data-footnote="${esc(d.footnote)}"${pod === 'small' ? '' : ' hidden'}>
        <table class="sg-table">
          <caption class="sg-caption">${esc(d.name)}: ${esc(d.columns[d.columns.length - 1].toLowerCase())}</caption>
          <thead><tr class="sg-table-head ${layout}">${columns.map((c) => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead>
          <tbody class="${layout}">
            ${body}
          </tbody>
        </table>
      </div>`
  }).join('\n      ')
}

function buckets() {
  return PILL_PODS.map((pod) => {
    const d = data[pod]
    return `<div class="sg-bucket-list" data-pod="${pod}"${pod === 'small' ? '' : ' hidden'}>
        <h3 class="sg-caption">${esc(d.name)}: pills per compartment by pill length</h3>
        ${d.buckets.map((b, i) => `<div class="sg-bucket-row"><span class="sg-bucket-pill sg-bucket-pill--${i + 1}"></span><span class="sg-bucket-label">${esc(b.label)}</span>${b.like ? `<em class="sg-bucket-like">${esc(b.like)}</em>` : ''}<span class="sg-bucket-count">${esc(b.count)}</span></div>`).join('\n        ')}
      </div>`
  }).join('\n      ')
}

export function sizeGuide(html) {
  return html
    .replace('<!--@size-guide specs-->', specs)
    .replace('<!--@size-guide tables-->', tables)
    .replace('<!--@size-guide buckets-->', buckets)
    .replace(/<!--@size-guide bucket-(heading|sub)-->/g, (_, key) => esc(data.small[key === 'heading' ? 'bucketHeading' : 'bucketSub']))
    .replace('<!--@size-guide footnote-->', () => esc(data.small.footnote))
}
