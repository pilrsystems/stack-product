// Product structured data (schema.org JSON-LD), built from partials/product-data.json.
// A page writes <!--@product-schema small-pill-pod--> in its <head>.
import { readFileSync } from 'fs'
import { resolve } from 'path'

const SITE = 'https://pilrsystems.com'
const inches = (value) => ({ '@type': 'QuantitativeValue', value: Number(value), unitCode: 'INH' })
const property = (name, value) => ({ '@type': 'PropertyValue', name, value })

export function productSchema(root, id) {
  const data = JSON.parse(readFileSync(resolve(root, 'partials/product-data.json'), 'utf8'))
  const p = data.products[id]
  if (!p) throw new Error('product-data.json has no product "' + id + '"')
  const c = data.common
  const single = p.pods.length === 1
  const specs = p.pods.flatMap((pod) => {
    const label = (name) => (single ? name : pod.name + ': ' + name.toLowerCase())
    return [
      ...(single ? [] : [property(label('Height x width x depth'), `${pod.heightIn} x ${pod.widthIn} x ${pod.depthIn} in (${pod.heightCm} x ${pod.widthCm} x ${pod.depthCm} cm)`)]),
      property(label('Compartments'), Number(pod.compartments)),
      property(label('Internal volume'), `${pod.flOz} fl oz (${pod.mL} mL)`),
    ]
  })
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.name,
    description: p.description,
    image: p.image,
    sku: p.sku,
    brand: { '@type': 'Brand', name: c.brand },
    color: c.color,
    material: c.material,
    ...(single ? { height: inches(p.pods[0].heightIn), width: inches(p.pods[0].widthIn), depth: inches(p.pods[0].depthIn) } : {}),
    additionalProperty: [property('Finish', c.finish), ...specs],
    // Only added once real reviews exist (see the note in product-data.json).
    ...(p.rating && p.rating.count > 0
      ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: p.rating.value, reviewCount: p.rating.count } }
      : {}),
    offers: {
      '@type': 'Offer',
      url: SITE + p.path,
      price: p.price,
      priceCurrency: c.currency,
      availability: 'https://schema.org/' + c.availability,
      shippingDetails: {
        '@type': 'OfferShippingDetails',
        description: c.shipping.description,
        shippingRate: { '@type': 'MonetaryAmount', value: c.shipping.rate, currency: c.currency },
        shippingDestination: { '@type': 'DefinedRegion', addressCountry: c.shipping.country },
      },
      hasMerchantReturnPolicy: {
        '@type': 'MerchantReturnPolicy',
        applicableCountry: c.returns.country,
        returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
        merchantReturnDays: c.returns.days,
        returnMethod: 'https://schema.org/ReturnByMail',
        returnFees: 'https://schema.org/ReturnFeesCustomerResponsibility',
        merchantReturnLink: SITE + c.returns.url,
      },
    },
  }
  return '<script type="application/ld+json">\n' + JSON.stringify(schema, null, 2).replace(/</g, '\\u003c') + '\n</script>'
}
