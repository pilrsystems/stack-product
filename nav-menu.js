// Phone menu toggle for pages that don't carry their own copy of the homepage nav script.
(function () {
  // Product pages start with the menu thumbnails held back (see data-defer-nav-imgs in style.css): let them load
  // shortly after the page has loaded, or straight away when the menu is opened or the Shop link is hovered.
  var root = document.documentElement;
  function liftHold() { root.removeAttribute('data-defer-nav-imgs'); }
  if (root.hasAttribute('data-defer-nav-imgs')) {
    var later = function () { setTimeout(liftHold, 1200); };
    if (document.readyState === 'complete') later(); else window.addEventListener('load', later);
    var shop = document.querySelector('.nav-has-dropdown');
    if (shop) shop.addEventListener('mouseenter', liftHold);
    setTimeout(liftHold, 8000);   // never stay held back, whatever happens to the load event
  }
  var hamburger = document.getElementById('nav-hamburger');
  var navLinks = document.getElementById('nav-links');
  if (!hamburger || !navLinks) return;
  hamburger.addEventListener('click', liftHold);
  var overlay = document.getElementById('nav-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'nav-overlay';
    overlay.id = 'nav-overlay';
    document.body.appendChild(overlay);
  }
  function setOpen(on) {
    hamburger.classList.toggle('open', on);
    navLinks.classList.toggle('open', on);
    overlay.classList.toggle('open', on);
    document.body.style.overflow = on ? 'hidden' : '';
  }
  hamburger.addEventListener('click', function () { setOpen(!navLinks.classList.contains('open')); });
  overlay.addEventListener('click', function () { setOpen(false); });
  navLinks.querySelectorAll('a').forEach(function (a) { a.addEventListener('click', function () { setOpen(false); }); });
})();
