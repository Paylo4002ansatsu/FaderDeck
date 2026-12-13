'use strict';

/* global indexedDB, getComputedStyle, document, window */
const { test, expect, devices } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const Module = require('node:module');
const { installDesktopOverlay } = require('./overlay-fixture.cjs');

let bridge;
let dataDirectory;

test.use({ ...devices['iPhone 13'], serviceWorkers: 'block' });

test.beforeAll(async () => {
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-lan-e2e-'));
  const previousDataDir = process.env.FADERDECK_DATA_DIR;
  const previousLanPort = process.env.FADER_BRIDGE_LAN_PORT;
  process.env.FADERDECK_DATA_DIR = dataDirectory;
  process.env.FADER_BRIDGE_LAN_PORT = '0';
  const originalLoad = Module._load;
  const midiStub = {
    Output: class {
      getPortCount() {
        return 0;
      }
      openVirtualPort() {}
      closePort() {}
    },
    Input: class {
      getPortCount() {
        return 0;
      }
      closePort() {}
    },
  };
  Module._load = function loadWithMidiStub(requested, parent, isMain) {
    if (requested === '@julusian/midi') return midiStub;
    if (requested === './bridge/entitlement-service.cjs') {
      const entitlement = { allowed: true, kind: 'trial' };
      return {
        createEntitlementService: () => ({
          getEntitlement: async () => entitlement,
          getCachedEntitlement: async () => entitlement,
        }),
      };
    }
    return originalLoad.call(this, requested, parent, isMain);
  };
  try {
    bridge = require('../../server.cjs');
    await bridge.start(0);
  } finally {
    Module._load = originalLoad;
    if (previousDataDir === undefined) delete process.env.FADERDECK_DATA_DIR;
    else process.env.FADERDECK_DATA_DIR = previousDataDir;
    if (previousLanPort === undefined) delete process.env.FADER_BRIDGE_LAN_PORT;
    else process.env.FADER_BRIDGE_LAN_PORT = previousLanPort;
  }
});

test.afterAll(async () => {
  if (bridge) await bridge.shutdown();
  if (dataDirectory) fs.rmSync(dataDirectory, { recursive: true, force: true });
});

test('desktop quick guide opens from the real panel and displays the REAPER guide', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 1180, height: 780 },
    userAgent: 'Mozilla/5.0 Chrome/140.0.0.0 Electron/38.0.0',
    serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${bridge.server.address().port}/`);
    await expect(page.locator('.rail-footer')).toBeVisible();
    await page.route('**/api/account/status', (route) =>
      route.fulfill({
        json: {
          session: { authenticated: true },
          entitlement: { allowed: true, kind: 'trial' },
        },
      }),
    );
    await installDesktopOverlay(page);

    await page.getByRole('button', { name: 'Guia rápido e MIDI Learn' }).click();
    const dialog = page.getByRole('dialog', { name: 'Guia rápido e MIDI Learn' });
    await expect(dialog).toBeVisible();
    const guide = page.frameLocator('iframe[title="Guia rápido e MIDI Learn"]');
    await guide.getByRole('link', { name: 'REAPER · Windows e macOS' }).click();
    const reaper = guide.locator('#reaper');
    await expect(reaper.getByRole('heading', { name: 'REAPER' })).toBeVisible();
    const screenshots = reaper.locator('img');
    await expect(screenshots).toHaveCount(8);
    for (const image of await screenshots.all()) {
      await image.scrollIntoViewIfNeeded();
      await expect(image).toHaveJSProperty('complete', true);
      expect(await image.evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
    }
    await dialog.getByRole('button', { name: 'Fechar' }).click();
    await expect(dialog).toBeHidden();
  } finally {
    await context.close();
  }
});

test('editor reorders a non-overlapping grid and stage keeps the saved order on desktop', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1400 },
    userAgent: 'Mozilla/5.0 Chrome/140.0.0.0 Electron/38.0.0',
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  await page.route('**/api/auth**', (route) => route.abort());
  await page.goto(`http://127.0.0.1:${bridge.server.address().port}/`);
  await expect(page.getByRole('slider', { name: 'Vocal' })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const request = indexedDB.open('faderdeck-local', 1);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const db = request.result;
              const read = db.transaction('workspace').objectStore('workspace').get('current');
              read.onsuccess = () => {
                db.close();
                resolve(Boolean(read.result));
              };
              read.onerror = () => reject(read.error);
            };
          }),
      ),
    )
    .toBe(true);
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('faderdeck-local', 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction('workspace', 'readwrite');
          const store = transaction.objectStore('workspace');
          const read = store.get('current');
          read.onsuccess = () => {
            const state = read.result;
            for (const control of state.pages[0].controls) {
              control.gridX = 0;
              control.gridY = 0;
            }
            store.put(state, 'current');
          };
          transaction.oncomplete = () => {
            db.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
  );
  await page.reload();
  await expect(page.getByRole('slider', { name: 'Vocal' })).toBeVisible();
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  const cards = page.locator('.panel-grid > .fader-card');
  await expect(cards).toHaveCount(8);

  const names = async (selector) =>
    page
      .locator(selector)
      .evaluateAll((elements) =>
        elements.map((element) => element.querySelector('.control-title').textContent.trim()),
      );
  const original = await names('.panel-grid > .fader-card');
  const first = cards.nth(0);
  const third = cards.nth(2);
  const sourceBox = await first.boundingBox();
  const targetBox = await third.boundingBox();
  const handleBox = await first.locator('.drag-handle').boundingBox();
  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + handleBox.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(
    startX + targetBox.x + targetBox.width / 2 - (sourceBox.x + sourceBox.width / 2),
    startY + targetBox.y + targetBox.height / 2 - (sourceBox.y + sourceBox.height / 2),
    { steps: 12 },
  );
  await expect(first).toHaveClass(/fd-grid-drag-placeholder/);
  await expect.poll(() => first.evaluate((element) => element.style.order)).toBe('2');
  await expect.poll(() => third.evaluate((element) => element.style.transition)).toContain('200ms');
  await page.mouse.up();
  const reordered = [original[1], original[2], original[0], ...original.slice(3)];
  await expect.poll(() => names('.panel-grid > .fader-card')).toEqual(reordered);

  await expect
    .poll(() =>
      cards.evaluateAll((elements) =>
        elements.every((element) => getComputedStyle(element).transform === 'none'),
      ),
    )
    .toBe(true);
  const rectangles = await cards.evaluateAll((elements) =>
    elements.map((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    }),
  );
  for (let i = 0; i < rectangles.length; i += 1) {
    for (let j = i + 1; j < rectangles.length; j += 1) {
      const a = rectangles[i];
      const b = rectangles[j];
      expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(
        true,
      );
    }
  }
  await page.getByRole('button', { name: 'Palco', exact: true }).click();
  await expect.poll(() => names('.stage-lane-fader')).toEqual(reordered);
  await expect(page.locator('.no-bridge-banner')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('slider', { name: 'Vocal' })).toBeVisible();
  await page.getByRole('button', { name: 'Palco', exact: true }).click();
  await expect.poll(() => names('.stage-lane-fader')).toEqual(reordered);
  await expect(page.locator('.no-bridge-banner')).toHaveCount(0);
  await page.getByRole('button', { name: 'Sair do modo Palco' }).click();
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  const returnSource = await cards.nth(0).boundingBox();
  const returnTarget = await cards.nth(2).boundingBox();
  const returnHandle = await cards.nth(0).locator('.drag-handle').boundingBox();
  const returnX = returnHandle.x + returnHandle.width / 2;
  const returnY = returnHandle.y + returnHandle.height / 2;
  await page.mouse.move(returnX, returnY);
  await page.mouse.down();
  await page.mouse.move(
    returnX + returnTarget.x + returnTarget.width / 2 - (returnSource.x + returnSource.width / 2),
    returnY + returnTarget.y + returnTarget.height / 2 - (returnSource.y + returnSource.height / 2),
    { steps: 12 },
  );
  await page.mouse.move(returnX, returnY, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => names('.panel-grid > .fader-card')).toEqual(reordered);
  await expect
    .poll(() =>
      cards.evaluateAll((elements) =>
        elements.every((element) => getComputedStyle(element).transform === 'none'),
      ),
    )
    .toBe(true);

  const cancelSource = await cards.nth(0).boundingBox();
  const cancelTarget = await cards.nth(2).boundingBox();
  const cancelHandle = await cards.nth(0).locator('.drag-handle').boundingBox();
  const cancelX = cancelHandle.x + cancelHandle.width / 2;
  const cancelY = cancelHandle.y + cancelHandle.height / 2;
  await page.mouse.move(cancelX, cancelY);
  await page.mouse.down();
  await page.mouse.move(
    cancelX + cancelTarget.x + cancelTarget.width / 2 - (cancelSource.x + cancelSource.width / 2),
    cancelY + cancelTarget.y + cancelTarget.height / 2 - (cancelSource.y + cancelSource.height / 2),
    { steps: 12 },
  );
  await expect(cards.nth(0)).toHaveClass(/fd-grid-drag-placeholder/);
  await page.locator('.panel-grid').dispatchEvent('pointercancel', { pointerId: 1 });
  await page.mouse.up();
  await expect(page.locator('.fd-grid-drag-ghost')).toHaveCount(0);
  await expect.poll(() => names('.panel-grid > .fader-card')).toEqual(reordered);
  await expect
    .poll(() =>
      cards.evaluateAll((elements) =>
        elements.every((element) => getComputedStyle(element).transform === 'none'),
      ),
    )
    .toBe(true);

  const rowSource = await cards.nth(0).boundingBox();
  const rowTarget = await cards.nth(7).boundingBox();
  const rowHandle = await cards.nth(0).locator('.drag-handle').boundingBox();
  expect(rowTarget.y).toBeGreaterThan(rowSource.y);
  const rowX = rowHandle.x + rowHandle.width / 2;
  const rowY = rowHandle.y + rowHandle.height / 2;
  await page.mouse.move(rowX, rowY);
  await page.mouse.down();
  await page.mouse.move(
    rowX + rowTarget.x + rowTarget.width / 2 - (rowSource.x + rowSource.width / 2),
    rowY + rowTarget.y + rowTarget.height / 2 - (rowSource.y + rowSource.height / 2),
    { steps: 1 },
  );
  await page.mouse.up();
  const acrossRows = [...reordered.slice(1), reordered[0]];
  await expect.poll(() => names('.panel-grid > .fader-card')).toEqual(acrossRows);
  await page.getByRole('button', { name: 'Palco', exact: true }).click();
  await expect.poll(() => names('.stage-lane-fader')).toEqual(acrossRows);
  await page.reload();
  await expect(page.getByRole('slider', { name: 'Vocal' })).toBeVisible();
  await page.getByRole('button', { name: 'Palco', exact: true }).click();
  await expect.poll(() => names('.stage-lane-fader')).toEqual(acrossRows);
  await context.close();
});

test('a disconnected desktop browser does not show the mobile pairing warning', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0',
    isMobile: false,
    hasTouch: false,
    serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    await page.route('**/api/auth**', (route) => route.abort());
    await page.goto(`http://127.0.0.1:${bridge.server.address().port}/`);
    await expect(page.getByRole('slider', { name: 'Vocal' })).toBeVisible();
    await page.getByRole('button', { name: 'Palco', exact: true }).click();
    await expect(page.locator('.no-bridge-banner')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('mobile displays pairing lockout and does not retry during the wait', async ({ page }) => {
  const url = bridge.mobileUrl();
  test.skip(new URL(url).hostname === '127.0.0.1', 'Nenhuma interface LAN disponível.');
  let attempts = 0;
  await page.route('**/api/auth?**', (route) => {
    attempts += 1;
    return route.fulfill({
      status: 429,
      headers: { 'Retry-After': '900' },
      json: { code: 'RATE_LIMITED', error: 'Aguarde 15 minutos.' },
    });
  });
  await page.goto(url);
  await expect(page.locator('.fd-mobile-status')).toHaveText('Aguarde 15 min para conectar');
  await page.waitForTimeout(2000);
  expect(attempts).toBe(1);
});

test('installed shell opens from cache when a secure local origin is offline', async ({
  browser,
}) => {
  const context = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'allow' });
  try {
    const page = await context.newPage();
    const url = new URL(bridge.mobileUrl());
    url.hostname = 'localhost';
    await page.goto(url.toString());
    await expect(page.locator('.fd-mobile-status')).toHaveText('Conectado');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
      .toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('.fd-mobile-status')).toHaveText('Reconectando ao FaderDeck...');
    await expect(page.locator('.app-shell')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('mobile reconnects to another endpoint only after verifying the bridge', async ({ page }) => {
  const port = bridge.getLanPort();
  const sockets = new Set();
  const proxy = http.createServer((request, response) => {
    const upstream = http.request(
      {
        host: '127.0.0.1',
        port,
        path: request.url,
        method: request.method,
        headers: { ...request.headers, host: `127.0.0.1:${port}` },
      },
      (incoming) => {
        response.writeHead(incoming.statusCode, incoming.headers);
        incoming.pipe(response);
      },
    );
    upstream.on('error', () => response.destroy());
    request.pipe(upstream);
  });
  proxy.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  proxy.on('upgrade', (request, socket, head) => {
    const upstream = net.connect(port, '127.0.0.1', () => {
      const headers = { ...request.headers, host: `127.0.0.1:${port}` };
      upstream.write(`${request.method} ${request.url} HTTP/${request.httpVersion}\r\n`);
      for (const [name, value] of Object.entries(headers)) upstream.write(`${name}: ${value}\r\n`);
      upstream.write('\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  const rogueRequests = [];
  const rogue = http.createServer((request, response) => {
    rogueRequests.push(request.url);
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    });
    response.end(JSON.stringify({ nonce: '0'.repeat(32), proof: '0'.repeat(64) }));
  });
  await Promise.all([
    new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => rogue.listen(0, '127.0.0.1', resolve)),
  ]);
  try {
    const url = new URL(bridge.mobileUrl());
    url.hostname = '127.0.0.1';
    const seenSockets = [];
    const pairingRequests = [];
    page.on('websocket', (socket) => seenSockets.push(socket.url()));
    page.on('request', (request) => {
      if (['/api/auth', '/api/device/challenge'].includes(new URL(request.url()).pathname))
        pairingRequests.push(request.url());
    });
    await page.goto(url.toString());
    await expect(page.locator('.fd-mobile-status')).toHaveText('Conectado');
    const secret = await page.evaluate(() => localStorage.getItem('faderdeck_pair_secret'));
    expect(secret).toMatch(/^[a-f0-9]{64}$/);
    await page.evaluate(
      ({ roguePort, proxyPort }) => {
        localStorage.setItem(
          'faderdeck_discovered_endpoints',
          JSON.stringify([
            { endpoint: `127.0.0.1:${proxyPort}`, type: 'lan' },
            { endpoint: `127.0.0.1:${roguePort}`, type: 'usb' },
          ]),
        );
      },
      { roguePort: rogue.address().port, proxyPort: proxy.address().port },
    );
    await page.route(`http://127.0.0.1:${port}/api/device/challenge*`, (route) => route.abort());
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect
      .poll(
        () => seenSockets.some((socket) => new URL(socket).port === String(proxy.address().port)),
        {
          timeout: 15000,
        },
      )
      .toBe(true);
    await expect(page.locator('.fd-mobile-status')).toHaveText('Conectado');
    expect(rogueRequests.some((request) => request.startsWith('/api/device/challenge'))).toBe(true);
    expect(
      rogueRequests.some((request) => request.includes(secret) || request.startsWith('/api/auth')),
    ).toBe(false);
    expect(pairingRequests.some((request) => request.includes(secret))).toBe(false);
    expect(
      await page.evaluate(() => JSON.parse(localStorage.getItem('faderdeck_known_endpoints'))),
    ).toContain(`127.0.0.1:${proxy.address().port}`);
    const id = await page.evaluate(() => localStorage.getItem('faderdeck_device_id'));
    const adminOrigin = `http://127.0.0.1:${bridge.getPort()}`;
    const headers = { Origin: adminOrigin, 'X-FaderDeck-Token': bridge.getToken() };
    const devices = await page.request.get(`${adminOrigin}/api/devices`, { headers });
    expect(devices.ok()).toBe(true);
    expect((await devices.json()).devices.some((device) => device.id === id)).toBe(true);
    const revoked = await page.request.post(`${adminOrigin}/api/devices/revoke`, {
      headers,
      data: { deviceId: id },
    });
    expect(revoked.ok()).toBe(true);
    await expect(page.locator('.fd-mobile-status')).toHaveText(
      'Sessão expirada — escaneie o novo QR Code no computador',
    );
    expect(await page.evaluate(() => localStorage.getItem('faderdeck_pair_secret'))).toBeNull();
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all([
      new Promise((resolve) => proxy.close(resolve)),
      new Promise((resolve) => rogue.close(resolve)),
    ]);
  }
});

test('mobile HTTP controller initializes, connects via WS and shows disconnect status', async ({
  page,
}) => {
  const url = bridge.mobileUrl();
  expect(new URL(url).protocol).toBe('http:');
  test.skip(new URL(url).hostname === '127.0.0.1', 'Nenhuma interface LAN disponível.');
  const sockets = [];
  let updateChecks = 0;
  await page.route('**/api/app/update-status', (route) => {
    updateChecks += 1;
    return route.fulfill({ json: { updateAvailable: true, latestVersion: '9.0.0' } });
  });
  page.on('websocket', (socket) => sockets.push(socket.url()));
  await page.goto(url);
  await expect(page.locator('#root')).not.toBeEmpty();
  await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
  expect(updateChecks).toBe(0);
  await expect.poll(() => sockets.some((socket) => socket.startsWith('ws://'))).toBe(true);
  await expect(page.getByRole('slider', { name: 'Vocal' })).toBeVisible();
  await expect(page.locator('.fd-mobile-status')).toHaveText('Conectado');
  const firstSocket = new URL(sockets[0]);
  expect(firstSocket.host).toBe(new URL(url).host);
  expect(firstSocket.pathname).toBe('/ws');
  expect(firstSocket.searchParams.get('token')).toBeNull();
  expect(firstSocket.searchParams.get('deviceId')).toBe(
    await page.evaluate(() => localStorage.getItem('faderdeck_device_id')),
  );
  expect(firstSocket.searchParams.get('proof')).toMatch(/^[a-f0-9]{64}$/);

  await page.evaluate(() => localStorage.setItem('faderdeck-bridge-url-v1', '127.0.0.1:8787'));
  sockets.length = 0;
  await page.reload();
  await expect(page.locator('.fd-mobile-status')).toHaveText('Conectado');
  expect(new URL(sockets[0]).host).toBe(new URL(url).host);

  const oldToken = bridge.getToken();
  const oldUrl = new URL(bridge.mobileUrl());
  let authAttempts = 0;
  page.on('request', (request) => {
    if (['/api/auth', '/api/device/pair'].includes(new URL(request.url()).pathname)) authAttempts++;
  });
  await page.getByRole('button', { name: 'Abrir Modo Palco' }).click();
  bridge.rotateToken();
  await expect(page.locator('.fd-mobile-status')).toHaveText(
    'Sessão expirada — escaneie o novo QR Code no computador',
  );
  await expect(page.locator('.fd-mobile-status')).toBeVisible();
  expect(
    await page.locator('.fd-mobile-status').evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(rect.x + 5, rect.y + rect.height / 2));
    }),
  ).toBe(true);
  await page.waitForTimeout(2000);
  expect(authAttempts).toBe(0);
  oldUrl.searchParams.set('reconnect-test', '1');
  await page.goto(oldUrl.toString());
  await expect(page.locator('.fd-mobile-status')).toHaveText(
    'Sessão expirada — escaneie o novo QR Code no computador',
  );
  expect(authAttempts).toBe(1);
  await page.waitForTimeout(2000);
  expect(authAttempts).toBe(1);
  const newQr = new URL(bridge.mobileUrl());
  newQr.searchParams.set('bridgeToken', oldToken);
  sockets.length = 0;
  await page.goto(newQr.toString());
  await expect(page.locator('.fd-mobile-status')).toHaveText('Conectado');
  expect(new URL(sockets[0]).searchParams.get('token')).toBeNull();
  expect(new URL(sockets[0]).searchParams.get('proof')).toMatch(/^[a-f0-9]{64}$/);
  await page.getByRole('button', { name: 'Abrir Modo Palco' }).click();
  await bridge.shutdown();
  await expect(page.getByRole('button', { name: 'Sair do modo Palco' })).toBeVisible();
  await expect(page.locator('.no-bridge-banner')).toBeHidden();
  const warningBox = await page.locator('.fd-mobile-toolbar').boundingBox();
  const faderBox = await page.locator('.stage-lane-fader').first().boundingBox();
  expect(warningBox.y + warningBox.height).toBeLessThanOrEqual(faderBox.y);
  await page.getByRole('button', { name: 'Sair do modo Palco' }).click();
  await expect(page.locator('.fd-mobile-status')).toHaveText('Reconectando ao FaderDeck...');
});
