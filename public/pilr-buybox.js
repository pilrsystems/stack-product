/* The site-wide discount (PilrPricing.SITE_PERCENT) on the prices written on a page, and the pre-order buy box
   (partials/buy-box.html). */
;(function (global) {
  function money(n) { n = Math.round(n * 100) / 100; return '$' + (Number.isInteger(n) ? n : n.toFixed(2)) }
  function sale(n) { return PilrPricing.sale(n) }
  // now: today's price before the 20% (with any stack discount); list: the undiscounted price; items: what is selected.
  function render(now, list, items) {
    var box = document.querySelector('.fs-offer')
    if (!box) return
    box.hidden = !(now > 0)
    if (!(now > 0)) return
    var price = sale(now)
    var was = Math.max(list, now)
    var percent = Math.round((1 - price / was) * 100)
    box.querySelector('.fs-now').textContent = money(price)
    box.querySelector('.fs-was').textContent = percent > 0 ? money(was) : ''
    box.querySelector('.fs-save').textContent = percent > 0 ? 'Save ' + percent + '%' : ''
    box.querySelector('.fs-save').hidden = !(percent > 0)
    // free scooper only with a Powder Pod (the Full Stack has one)
    box.querySelector('.fs-giftwrap').hidden = !(items || []).some(function (w) {
      return w.product.id === 'powder-pod' || w.product.id === 'classic-stack'
    })
  }
  // The price in the bar that follows you down the page, and the Full Stack row inside "Add a Pod".
  function pagePrices() {
    var row = document.querySelector('.pod-add-offer-row .pod-add-row-sale')
    if (row) row.textContent = money(sale(Number(row.textContent.replace(/[^0-9.]/g, ''))))
    var bar = document.querySelector('.product-sticky-price')
    if (!bar) return
    // the Full Stack's list price is its three pods bought apart, not the $68 written in the page
    var title = document.querySelector('.product-title-price .bc-price-strike')
    var list = Number((title || bar).textContent.replace(/[^0-9.]/g, ''))
    var now = Number(bar.textContent.replace(/[^0-9.]/g, ''))
    bar.innerHTML = '<s>' + money(list) + '</s> ' + money(sale(now))
  }
  // The price by the title, on the pages with nothing to choose (scooper, lid).
  function title(list) {
    var el = document.querySelector('.product-title-price')
    if (el) el.innerHTML = '<span class="pod-add-row-sale">' + money(sale(list)) + '</span> <s>' + money(list) + '</s>'
  }
  pagePrices()
  global.PilrBuyBox = { render: render, sale: sale, money: money, title: title }
})(window)
