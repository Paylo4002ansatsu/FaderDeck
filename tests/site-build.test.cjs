'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const siteOrigin = 'https://faderdeck.com.br';

test('hosting security headers apply to all portal routes', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  const route = config.headers.find((entry) => entry.source === '/(.*)');
  assert.ok(route);
  const headers = Object.fromEntries(
    route.headers.map(({ key, value }) => [key.toLowerCase(), value]),
  );
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal(headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.equal(headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
  assert.equal(headers['cache-control'], 'no-store, no-cache, must-revalidate, private');
  assert.match(headers['content-security-policy'], /(?:^|; )script-src 'self'(?:;|$)/);
  assert.match(headers['content-security-policy'], /(?:^|; )style-src 'self'(?:;|$)/);
  assert.doesNotMatch(headers['content-security-policy'], /unsafe-inline|unsafe-eval/);
  assert.match(headers['content-security-policy'], /(?:^|; )frame-ancestors 'self'(?:;|$)/);
  assert.match(headers['content-security-policy'], /https:\/\/\*\.supabase\.co/);
  assert.equal(headers['access-control-allow-origin'], undefined);
});

test('production site includes its pages, internal links and referenced assets', (t) => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-site-test-'));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  execFileSync(
    process.execPath,
    [
      path.join(root, 'node_modules/vite/bin/vite.js'),
      'build',
      '--config',
      path.join(root, 'vite.config.mjs'),
      '--outDir',
      output,
      '--emptyOutDir',
    ],
    { cwd: root, stdio: 'pipe' },
  );

  function checkReference(reference, from) {
    if (/^(?:data:|mailto:|tel:|javascript:)/i.test(reference)) return;
    const url = new URL(reference, `${siteOrigin}/${from}`);
    if (url.origin !== siteOrigin) return;
    const relativePath = decodeURIComponent(url.pathname.slice(1)) || 'index.html';
    const filePath = path.join(output, relativePath);
    assert.ok(fs.existsSync(filePath), `${from}: missing ${url.pathname}`);
    if (url.hash) {
      const target = fs.readFileSync(filePath, 'utf8');
      const ids = [...target.matchAll(/\bid=["']([^"']+)["']/g)].map((match) => match[1]);
      assert.ok(
        ids.includes(decodeURIComponent(url.hash.slice(1))),
        `${from}: missing ${url.hash}`,
      );
    }
  }

  for (const page of ['index.html', 'guia-midi-windows.html']) {
    const pagePath = path.join(output, page);
    assert.ok(fs.existsSync(pagePath), `missing page ${page}`);
    const html = fs.readFileSync(pagePath, 'utf8');
    assert.doesNotMatch(html, /\sstyle\s*=/i, `${page}: inline style attributes conflict with CSP`);
    assert.doesNotMatch(html, /<style\b/i, `${page}: inline style blocks conflict with CSP`);
    const inlineScript = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].find(
      ([, attributes, body]) => !/\bsrc\s*=/.test(attributes) && body.trim(),
    );
    assert.equal(inlineScript, undefined, `${page}: inline scripts conflict with CSP`);
    if (page === 'guia-midi-windows.html') {
      const reaperImages = [...html.matchAll(/<img\b[^>]*\bsrc="([^"]*reaper[^"]*\.png)"[^>]*>/g)];
      assert.equal(reaperImages.length, 8);
      for (const [, src] of reaperImages) {
        assert.doesNotMatch(src, /\s|%20/);
        checkReference(src, page);
      }
    }
    assert.match(
      html,
      /<link rel="icon" href="\/favicon\.ico\?v=1" type="image\/x-icon" sizes="32x32"/,
    );
    assert.match(html, /<link rel="apple-touch-icon" href="\/faderdeck-icon\.png"/);
    for (const match of html.matchAll(/\b(?:href|src)=["']([^"']+)["']/g)) {
      checkReference(match[1], page);
    }
    for (const match of html.matchAll(
      /<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/g,
    )) {
      checkReference(match[1], page);
    }
  }

  const assets = path.join(output, 'assets');
  for (const file of fs.readdirSync(assets).filter((name) => name.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(assets, file), 'utf8');
    for (const match of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
      checkReference(match[1], `assets/${file}`);
    }
  }
});
