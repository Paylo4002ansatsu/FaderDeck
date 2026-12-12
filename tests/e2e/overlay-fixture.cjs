'use strict';

/* global window */
const fs = require('node:fs');
const path = require('node:path');

const assets = path.resolve(__dirname, '../../assets');

async function installDesktopOverlay(page) {
  const templates = fs.readFileSync(path.join(assets, 'qr-overlay.html'), 'utf8');
  await page.addStyleTag({ path: path.join(assets, 'qr-overlay.css') });
  await page.evaluate((html) => {
    window.__fdQrTemplates = html;
  }, templates);
  await page.addScriptTag({ path: path.join(assets, 'qr-overlay.js') });
}

module.exports = { installDesktopOverlay };
