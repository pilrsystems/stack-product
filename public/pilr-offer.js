/* Shared by the product pages and Build Your System.
   PilrOffer(wanted): `wanted()` returns what the page's Add to cart button would add right now, as
   [{ product, quantity }]. `title()` returns { el, now, list }: the page's price at the top, its amount before the
   site-wide discount, and its undiscounted amount. That price is replaced by the discounted one, the undiscounted
   one crossed out, and a 'You saved' tag with the difference.
   `buttons()` lists the page's add buttons as [{ el, list }]. */
;(function (global) {
  function money(n) { return '$' + (Number.isInteger(n) ? n : n.toFixed(2)) }   // US dollars; pilr-currency.js converts the page text
  function cents(n) { return Math.round(n * 100) / 100 }

  var ADDED = 'ADDED TO CART'

  // opts.once (Build Your System): the button stays "Added to cart" while the cart holds the selection, and a click adds
  // only what is missing. Without it (the product pages) every click adds the selection again, and the button always
  // goes back to "ADD TO CART", so a second, third ... unit can be added after the cart is closed.
  global.PilrOffer = function (wanted, title, buttons, opts) {
    var once = !!(opts && opts.once)
    // The part of `list` the cart does not hold yet, so nothing is ever doubled.
    function missing(list) {
      var items = PilrCart.get().items
      return PilrCart.expand(list).map(function (w) {
        var have = items.reduce(function (n, i) { return n + (i.id === w.product.id ? i.quantity : 0) }, 0)
        return { product: w.product, quantity: Math.max(0, w.quantity - have) }
      }).filter(function (w) { return w.quantity > 0 })
    }
    function addMissing(list) {
      var rest = missing(list)
      PilrCart.addMany(rest)
      return rest.length
    }
    var priceBox = null
    // Where the text baseline of `el` sits on screen.
    function baseline(el) {
      var mark = document.createElement('span')
      mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'
      el.insertBefore(mark, el.firstChild)
      var y = mark.getBoundingClientRect().bottom
      el.removeChild(mark)
      return y
    }
    // Lay the new price exactly over the old one (same right edge, same baseline). The old price stays in
    // place, invisible, and the new one is out of the page flow, so nothing on the page moves.
    function place(oldEl) {
      var parent = priceBox.parentNode
      parent.style.position = 'relative'
      var p = parent.getBoundingClientRect(), o = oldEl.getBoundingClientRect()
      priceBox.style.right = (p.right - o.right) + 'px'
      priceBox.style.top = (o.top - p.top) + 'px'
      var oldText = oldEl.querySelector('b') || oldEl
      var shift = baseline(oldText) - baseline(priceBox.querySelector('b'))
      priceBox.style.top = (o.top - p.top + shift) + 'px'
    }
    // Tells the main add-to-cart button (src/preorder.js) which USD price to show after its label: the discounted
    // one while the code is applied, null when the page's own price applies.
    function announce(usd) {
      global.PilrOfferPrice = usd
      try { global.dispatchEvent(new CustomEvent('pilr:offer-price', { detail: { usd: usd } })) } catch (_) {}
    }
    function showPrice() {
      var t = title && title()
      if (!t || !t.el) return
      if (global.PilrBuyBox) global.PilrBuyBox.render(t.now, t.list, wanted())
      var on = PilrPricing.SITE_PERCENT > 0 && t.now > 0
      if (!priceBox) {
        priceBox = document.createElement('span')
        priceBox.className = 'bf-price'
        priceBox.setAttribute('aria-live', 'polite')
        t.el.parentNode.insertBefore(priceBox, t.el.nextSibling)
      }
      t.el.classList.toggle('bf-price-replaced', on)
      priceBox.hidden = !on
      if (!on) { priceBox.textContent = ''; announce(null); return }
      var now = PilrPricing.sale(t.now)
      announce(now)
      var list = cents(Math.max(t.list, t.now))
      priceBox.innerHTML = '<span class="bf-price-line"><b>' + money(now) + '</b><s>' + money(list) + '</s></span>' +
        '<span class="bf-price-save">You saved ' + money(cents(list - now)) + '</span>'
      // the new price follows the price it replaces (weight, colour, and size) on this page and screen
      var old = getComputedStyle(t.el.querySelector('b') || t.el)
      var b = priceBox.querySelector('b')
      b.style.fontSize = (parseFloat(old.fontSize) * 0.85).toFixed(1) + 'px'   // a little smaller: the longer amount (with cents) looks bigger at the same size
      b.style.fontWeight = old.fontWeight
      b.style.color = old.color
      b.style.fontFamily = old.fontFamily
      b.style.letterSpacing = old.letterSpacing
      // a crossed-out price that was already showing keeps its own size
      var struck = t.el.querySelector('.bc-price-strike, .pod-add-row-strike, s')
      if (struck && !struck.hidden) {
        var was = getComputedStyle(struck)
        priceBox.querySelector('s').style.fontSize = was.fontSize
        priceBox.querySelector('s').style.letterSpacing = was.letterSpacing
      }
      place(t.el)
    }
    function showAdded() {
      ;(buttons ? buttons() : []).forEach(function (b) {
        if (!b.el) return
        var added = once && b.list.length > 0 && missing(b.list).length === 0
        if (added && b.el.textContent !== ADDED) {
          b.el.dataset.label = b.el.innerHTML
          b.el.textContent = ADDED
        } else if (!added && b.el.textContent === ADDED) {
          b.el.innerHTML = b.el.dataset.label
        }
      })
    }
    function sync() {
      showPrice()
      showAdded()
    }

    global.addEventListener('pilr:cart-updated', sync)
    global.addEventListener('storage', sync)
    global.addEventListener('pageshow', sync)
    // the old price changes size with the screen; keep the new one matching it
    global.addEventListener('resize', showPrice)
    global.addEventListener('load', showPrice)
    if (document.fonts) document.fonts.ready.then(showPrice)
    var shownTitle = title && title()
    if (shownTitle && shownTitle.el && global.ResizeObserver) new ResizeObserver(showPrice).observe(shownTitle.el.parentNode)
    sync()

    return {
      sync: sync,
      // For the add-to-cart buttons: add the selection (once mode: only what the cart does not hold yet), then open the cart.
      preorder: function (list) {
        if (once) addMissing(list)
        else PilrCart.addMany(list)
        PilrCart.openDrawer()
      },
    }
  }
})(window)
