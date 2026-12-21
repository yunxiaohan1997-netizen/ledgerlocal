/* LedgerLocal central configuration. Nothing here is secret: PUBLIC_KEY is the Ed25519 *public* key used to verify license keys offline.
 * To go live, replace the two Stripe Payment Link placeholders (or run: node scripts/set_links.mjs <earlyBirdUrl> <standardUrl>). */
(function (root, factory) {
  var cfg = factory();
  if (typeof module === 'object' && module.exports) module.exports = cfg;
  else root.LL_CONFIG = cfg;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  return {
    PUBLIC_KEY: 'aoFSgDD0HteY8jB6Jxp43309aQSWngtBrB00CpfKSis',
    EARLY_BIRD_URL: 'https://buy.stripe.com/9B6cN64VO0gydJB5zjdnW03',
    STANDARD_URL: 'https://buy.stripe.com/aFa14ofAsbZg9tl4vfdnW02',
    EARLY_BIRD_PRICE: 19,
    STANDARD_PRICE: 29,
    SUPPORT_EMAIL: 'hyunxiao.346@mail.grokbot.com',
    HOMEPAGE_URL: 'https://yunxiaohan1997-netizen.github.io/ledgerlocal/',
    FREE_MAX_PAGES: 5,
    FREE_MAX_ROWS: 30
  };
});
