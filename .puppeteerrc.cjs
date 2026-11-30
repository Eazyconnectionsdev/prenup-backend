// Puppeteer's default Chromium cache is $HOME/.cache/puppeteer, which means the
// browser is found or not found depending on *which user* is asking. That is
// the difference between a laptop (install and run are the same user) and this
// server (deps installed as the deploy user, pm2 running the app as another, or
// as root with HOME=/root). Install succeeds, the app starts fine, and then
// every PDF render fails with "Could not find Chrome".
//
// Pinning the cache into the project removes the variable: whoever installs and
// whoever runs resolve the same path. PUPPETEER_CACHE_DIR still wins if a
// deploy wants the browser somewhere shared.
//
// After adding or changing this, the browser must be installed into the new
// location once:   npx puppeteer browsers install chrome

const { join } = require('path');

module.exports = {
  cacheDirectory: process.env.PUPPETEER_CACHE_DIR || join(__dirname, '.cache', 'puppeteer'),
};
