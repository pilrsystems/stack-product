/* Trybe attribution pixel (creator attribution), custom tracking domain track.pilrsystems.com.
   Same snippet Trybe gave us, kept in one file so every page loads it the same way.
   autoTracking is "false": the pixel records page views and captures the ?trybe= click id;
   product views and add-to-cart can be sent with window.trybe.productViewed / addToCart. */
(function (w, d, p, s, u, pl, at) {
  w._trybe = w._trybe || { pixelCode: p, storeId: s, platform: pl, autoTracking: at, customDomain: "track.pilrsystems.com", serviceUrl: "https://j.jointrybe.com" };
  var script = d.createElement('script');
  script.src = u + '/pixel.js';
  script.async = true;
  script.setAttribute('data-pixel-code', p);
  script.setAttribute('data-store-id', s);
  script.setAttribute('data-platform', pl);
  script.setAttribute('data-auto-tracking', at);
  d.head.appendChild(script);
})(window, document, "px_0dfe1aac6997", "e1b9b1cc-0957-4b54-b04e-3bbb9efecce2", "https://track.pilrsystems.com", "CUSTOM", "false");
