'use strict';

/* global indexedDB */
const { test, expect, devices } = require('@playwright/test');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const WebSocket = require('ws');
const { installDesktopOverlay } = require('./overlay-fixture.cjs');

let bridge;
let directory;
let input;
const sentMidi = [];
const entitlement = { allowed: true, kind: 'trial' };

test.beforeAll(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-sync-'));
  const previousDir = process.env.FADERDECK_DATA_DIR;
  const previousLan = process.env.FADER_BRIDGE_LAN_PORT;
  process.env.FADERDECK_DATA_DIR = directory;
  process.env.FADER_BRIDGE_LAN_PORT = '0';
  const originalLoad = Module._load;
  const midi = {
    Output: class {
      getPortCount() {
        return 1;
      }
      getPortName() {
        return 'FaderDeck';
      }
      openPort() {}
      openVirtualPort() {}
      closePort() {}
      sendMessage(bytes) {
        sentMidi.push(bytes);
      }
    },
    Input: class extends EventEmitter {
      getPortCount() {
        return 1;
      }
      getPortName() {
        return 'DAW';
      }
      ignoreTypes() {}
      openPort() {
        input = this;
      }
      closePort() {}
    },
  };
  Module._load = function stub(request, parent, isMain) {
    if (request === '@julusian/midi') return midi;
    if (request === './bridge/entitlement-service.cjs')
      return {
        createEntitlementService: () => ({
          getEntitlement: async () => entitlement,
          getCachedEntitlement: async () => entitlement,
        }),
      };
    if (request === './bridge/supabase-client.cjs')
      return {
        isSupabaseConfigured: () => true,
        getCurrentSession: async () => ({ user: { id: 'test', email: 'test@example.com' } }),
        invokeEdgeFunction: async () => ({ trial: {}, expired: false }),
      };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    bridge = require('../../server.cjs');
    await bridge.start(0);
  } finally {
    Module._load = originalLoad;
    if (previousDir === undefined) delete process.env.FADERDECK_DATA_DIR;
    else process.env.FADERDECK_DATA_DIR = previousDir;
    if (previousLan === undefined) delete process.env.FADER_BRIDGE_LAN_PORT;
    else process.env.FADER_BRIDGE_LAN_PORT = previousLan;
  }
});

test.afterAll(async () => {
  if (bridge) await bridge.shutdown();
  if (directory) fs.rmSync(directory, { recursive: true, force: true });
});

test('MIDI configuration displays the mapping tip on desktop and mobile', async ({ browser }) => {
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 Chrome/140.0.0.0 Electron/38.0.0',
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  try {
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`http://127.0.0.1:${bridge.getPort()}/bridge`);
      await page.locator('.bridge-tools > summary').click();
      const tip = page.locator('.midi-mapping-tip');
      await expect(tip.getByRole('heading', { name: /dica importante/i })).toBeVisible();
      await expect(tip.locator('li')).toHaveCount(4);
      expect(
        await page.locator('html').evaluate((element) => element.scrollWidth),
      ).toBeLessThanOrEqual(width);
      expect(await tip.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
        await tip.evaluate((element) => element.clientWidth),
      );
    }
  } finally {
    await context.close();
  }
});

test('desktop, phone and DAW synchronize controls and QR connection feedback', async ({
  browser,
}) => {
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    userAgent: 'Mozilla/5.0 Chrome/140.0.0.0 Electron/38.0.0',
    serviceWorkers: 'block',
  });
  const phone = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'block' });
  await phone.addInitScript(() => {
    localStorage.setItem('faderdeck.mobile.showNames', 'false');
    localStorage.setItem('faderdeck.stage.showNames', 'false');
  });
  const tablet = await browser.newContext({
    viewport: { width: 1024, height: 768 },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
    serviceWorkers: 'block',
  });
  await tablet.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
  });
  const computer = await desktop.newPage();
  const mobile = await phone.newPage();
  try {
    await computer.goto(`http://127.0.0.1:${bridge.getPort()}/`);
    await installDesktopOverlay(computer);
    await expect(computer.locator('.fd-connection-indicator')).toHaveText(
      'Nenhum celular conectado',
    );
    await expect(computer.getByRole('button', { name: 'Abrir configurações MIDI' })).toContainText(
      'Conectado',
    );
    const selected = await computer.evaluate(async (token) => {
      const response = await fetch('/api/ports/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-FaderDeck-Token': token },
        body: JSON.stringify({ token, outputIndex: 0, inputIndex: 0 }),
      });
      return response.status;
    }, bridge.getToken());
    expect(selected).toBe(200);
    await expect
      .poll(() =>
        computer.evaluate(
          () =>
            new Promise((resolve, reject) => {
              const open = indexedDB.open('faderdeck-local', 1);
              open.onerror = () => reject(open.error);
              open.onsuccess = () => {
                const db = open.result;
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
    const layout = await computer.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open('faderdeck-local', 1);
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const read = db.transaction('workspace').objectStore('workspace').get('current');
            read.onsuccess = () => {
              db.close();
              resolve(read.result);
            };
            read.onerror = () => reject(read.error);
          };
        }),
    );
    const savedPad = {
      id: 'legacy-pad',
      kind: 'pad',
      name: 'Pad legado',
      message: 'note',
      number: 42,
      channel: 2,
      velocity: 100,
      mode: 'toggle',
    };
    layout.pages[0].controls.splice(1, 0, savedPad);
    await computer.locator('input[type=file]').setInputFiles({
      name: 'legacy.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(layout)),
    });
    await expect(computer.getByText('Layout importado.', { exact: false })).toBeVisible();
    await computer.getByRole('button', { name: 'Palco', exact: true }).click();
    await expect(computer.locator('.stage-lane-fader')).toHaveCount(8);
    await expect(computer.locator('.stage-pad-panel')).toHaveCount(0);
    await computer.locator('.stage-exit-handle').click();
    await computer.getByRole('button', { name: 'Editar', exact: true }).click();
    await expect(computer.getByRole('button', { name: 'Pad', exact: true })).toHaveCount(0);
    await expect(computer.locator('.pad-card')).toHaveCount(0);
    await expect(computer.locator('.panel-heading-tools')).not.toContainText('CONTROLES');
    await expect(computer.locator('.toolbar-summary')).toContainText('8 faders');
    await computer.setViewportSize({ width: 650, height: 1000 });
    await computer.getByRole('button', { name: 'Abrir menu' }).click();
    await expect(computer.getByRole('button', { name: 'Adicionar fader' })).toBeVisible();
    await expect(computer.getByRole('button', { name: 'Adicionar pad' })).toHaveCount(0);
    await computer.getByRole('button', { name: 'Abrir menu' }).click();
    await computer.setViewportSize({ width: 1440, height: 1000 });
    await computer.getByRole('button', { name: 'Template', exact: true }).click();
    await expect(computer.locator('.template-card')).toHaveCount(2);
    await computer.getByRole('button', { name: 'Fechar', exact: true }).click();
    await computer.getByRole('button', { name: 'Mais opções' }).click();
    await expect(computer.getByText('Vibração nos pads', { exact: false })).toHaveCount(0);
    const downloadPromise = computer.waitForEvent('download');
    await computer.getByRole('button', { name: 'Exportar JSON' }).last().click();
    const download = await downloadPromise;
    const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    expect(exported.pages[0].controls.find((control) => control.id === 'legacy-pad')).toMatchObject(
      savedPad,
    );
    await computer.getByRole('button', { name: 'Tocar', exact: true }).click();
    await computer.getByRole('slider', { name: 'Vocal' }).focus();
    await computer.keyboard.press('Home');
    await expect
      .poll(() => sentMidi.some((bytes) => bytes[0] === 176 && bytes[1] === 1 && bytes[2] === 0))
      .toBe(true);
    await computer.locator('.fd-connection-indicator').click();
    await expect(computer.getByRole('dialog', { name: 'Conectar celular' })).toBeVisible();
    const rejected = await new Promise((resolve) => {
      const socket = new WebSocket(
        `ws://127.0.0.1:${bridge.getLanPort()}/ws?token=wrong&device=mobile`,
        {
          headers: {
            'User-Agent': 'iPhone Mobile',
            Origin: `http://127.0.0.1:${bridge.getLanPort()}`,
          },
        },
      );
      socket.on('unexpected-response', (_request, response) => resolve(response.statusCode));
      socket.on('error', () => resolve(0));
    });
    expect(rejected).toBe(401);
    await expect(computer.locator('.fd-connection-indicator')).toHaveText(
      'Nenhum celular conectado',
    );

    await mobile.goto(`http://127.0.0.1:${bridge.getLanPort()}/#bridgeToken=${bridge.getToken()}`);
    await expect(mobile.locator('.fd-mobile-status')).toHaveText('Conectado');
    await expect(mobile.getByRole('button', { name: 'Editar', exact: true })).toBeHidden();
    await expect(mobile.getByRole('button', { name: 'Abrir configurações MIDI' })).toBeHidden();
    await expect(mobile.locator('.learn-chip').first()).toBeHidden();
    await expect(mobile.locator('.panel-grid .control-title').first()).toBeVisible();
    await expect(mobile.getByRole('button', { name: /nomes/i })).toHaveCount(0);
    await expect(mobile.locator('.fd-mobile-stage-icon svg')).toHaveCount(1);
    expect(
      await mobile.locator('.fd-mobile-stage-icon svg').evaluate((icon) => icon.outerHTML),
    ).toBe(await mobile.locator('.topbar .stage-toggle svg').evaluate((icon) => icon.outerHTML));
    await expect(computer.getByRole('dialog', { name: 'Conectar celular' })).toHaveCount(0);
    await expect(computer.getByText('Dispositivo conectado')).toBeVisible();
    await expect(computer.locator('.fd-connection-indicator')).toHaveText('Celular conectado');
    await expect(mobile.locator('.pad-card')).toHaveCount(0);
    await expect(mobile.getByRole('slider', { name: 'Vocal' })).toHaveAttribute(
      'aria-valuenow',
      '0',
    );
    const ids = (page) =>
      page
        .locator('.panel-grid > .control-card')
        .evaluateAll((controls) => controls.map((control) => control.dataset.controlId));
    expect(await ids(mobile)).toEqual(await ids(computer));

    await mobile.getByRole('slider', { name: 'Vocal' }).focus();
    await mobile.keyboard.press('End');
    await expect(computer.getByRole('slider', { name: 'Vocal' })).toHaveAttribute(
      'aria-valuenow',
      '127',
    );
    await expect
      .poll(() => sentMidi.some((bytes) => bytes[0] === 176 && bytes[1] === 1 && bytes[2] === 127))
      .toBe(true);
    await computer.getByRole('slider', { name: 'Vocal' }).focus();
    await computer.keyboard.press('Home');
    await expect(mobile.getByRole('slider', { name: 'Vocal' })).toHaveAttribute(
      'aria-valuenow',
      '0',
    );
    const beforeDaw = sentMidi.length;
    input.emit('message', 0, [0xb0, 1, 64]);
    await expect(computer.getByRole('slider', { name: 'Vocal' })).toHaveAttribute(
      'aria-valuenow',
      '64',
    );
    await expect(mobile.getByRole('slider', { name: 'Vocal' })).toHaveAttribute(
      'aria-valuenow',
      '64',
    );
    expect(sentMidi.length).toBe(beforeDaw);

    await mobile.getByRole('button', { name: 'Abrir Modo Palco' }).click();
    await expect(mobile.locator('.fd-mobile-status')).toBeHidden();
    await expect(mobile.getByRole('button', { name: 'Sair do modo Palco' })).toHaveText('✕ Sair');
    await expect(mobile.locator('.mobile-page-tabs')).toBeHidden();
    await expect(mobile.locator('.stage-page-dots')).toBeHidden();
    await expect(mobile.locator('.stage-pad-panel')).toHaveCount(0);
    await expect(mobile.locator('.stage-lane-fader').first()).toBeVisible();
    const badge = await mobile.locator('.fd-mobile-toolbar').boundingBox();
    const fader = await mobile.locator('.stage-lane-fader').first().boundingBox();
    expect(badge.y + badge.height).toBeLessThanOrEqual(fader.y);
    expect(badge.height).toBe(40);
    expect(fader.width).toBeGreaterThanOrEqual(84);
    expect(fader.width).toBeLessThanOrEqual(96);
    await expect(mobile.locator('.stage-fader-rail')).toHaveCSS('gap', '12px');
    await expect(mobile.locator('.stage-lane-fader .control-title').first()).toBeVisible();
    await mobile.getByRole('button', { name: 'Sair do modo Palco' }).click();
    await expect(mobile.locator('.panel-grid .control-title').first()).toBeVisible();
    await expect(mobile.getByRole('button', { name: 'Abrir Modo Palco' })).toBeVisible();
    await mobile.setViewportSize({ width: 844, height: 390 });
    await mobile.getByRole('button', { name: 'Abrir Modo Palco' }).click();
    await expect(mobile.locator('.stage-fader-rail')).toHaveCSS('gap', '10px');
    const landscapeLane = await mobile.locator('.stage-lane-fader').first().boundingBox();
    expect(landscapeLane.width).toBeGreaterThanOrEqual(120);
    expect(landscapeLane.width).toBeLessThanOrEqual(148);
    const landscapeThumb = await mobile
      .locator('.stage-lane-fader .fader-thumb')
      .first()
      .boundingBox();
    expect(landscapeThumb.width).toBe(64);
    await expect(mobile.locator('.stage-lane-fader')).toHaveCount(8);
    const landscapeScroll = mobile.locator('.stage-fader-scroll');
    expect(
      await landscapeScroll.evaluate((element) => element.scrollWidth > element.clientWidth),
    ).toBe(true);
    await mobile.locator('.stage-lane-fader').last().scrollIntoViewIfNeeded();
    await expect
      .poll(() => landscapeScroll.evaluate((element) => element.scrollLeft))
      .toBeGreaterThan(0);
    await mobile.setViewportSize({ width: 390, height: 844 });
    await expect(mobile.locator('.stage-fader-rail')).toHaveCSS('gap', '12px');
    const scroll = mobile.locator('.stage-fader-scroll');
    expect(await scroll.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
      true,
    );
    await scroll.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    await expect.poll(() => scroll.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    await scroll.evaluate((element) => {
      element.scrollLeft = 0;
    });
    const tracks = mobile.locator('.stage-lane-fader .fader-track');
    const firstTrack = await tracks.nth(0).boundingBox();
    const secondTrack = await tracks.nth(1).boundingBox();
    const touch = await mobile.context().newCDPSession(mobile);
    const point = (box, id, fraction) => ({
      x: box.x + box.width / 2,
      y: box.y + box.height * fraction,
      id,
    });
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [point(firstTrack, 1, 0.8), point(secondTrack, 2, 0.8)],
    });
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [point(firstTrack, 1, 0.2), point(secondTrack, 2, 0.2)],
    });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect
      .poll(async () => Number(await tracks.nth(0).getAttribute('aria-valuenow')))
      .toBeGreaterThan(90);
    await expect
      .poll(async () => Number(await tracks.nth(1).getAttribute('aria-valuenow')))
      .toBeGreaterThan(90);
    expect(await scroll.evaluate((element) => element.scrollLeft)).toBe(0);
    const scrollBox = await scroll.boundingBox();
    const headerY = scrollBox.y + 12;
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: scrollBox.x + 300, y: headerY, id: 3 }],
    });
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: scrollBox.x + 110, y: headerY, id: 3 }],
    });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => scroll.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    const secondMobile = await tablet.newPage();
    await secondMobile.goto(
      `http://127.0.0.1:${bridge.getLanPort()}/#bridgeToken=${bridge.getToken()}`,
    );
    await expect(secondMobile.getByRole('slider', { name: 'Vocal' })).toHaveAttribute(
      'aria-valuenow',
      await tracks.nth(0).getAttribute('aria-valuenow'),
    );
    expect(await ids(secondMobile)).toEqual(await ids(computer));
    await expect(secondMobile.getByRole('button', { name: 'Editar', exact: true })).toBeHidden();
    await secondMobile.getByRole('button', { name: 'Abrir Modo Palco' }).click();
    const tabletLane = await secondMobile.locator('.stage-lane-fader').first().boundingBox();
    expect(tabletLane.width).toBeGreaterThanOrEqual(76);
    expect(tabletLane.width).toBeLessThanOrEqual(110);
    await expect(secondMobile.locator('.stage-fader-rail')).toHaveCSS('gap', '4px');
    await secondMobile.setViewportSize({ width: 768, height: 1024 });
    const portraitTabletLane = await secondMobile
      .locator('.stage-lane-fader')
      .first()
      .boundingBox();
    expect(portraitTabletLane.width).toBeGreaterThanOrEqual(84);
    expect(portraitTabletLane.width).toBeLessThanOrEqual(96);
    await expect(secondMobile.locator('.stage-fader-rail')).toHaveCSS('gap', '12px');
    await expect(secondMobile.locator('.stage-lane-fader .control-title').first()).toBeVisible();
    await secondMobile.getByRole('button', { name: 'Sair do modo Palco' }).click();
    await expect(secondMobile.locator('.panel-grid .control-title').first()).toBeVisible();
    await secondMobile.getByRole('button', { name: 'Abrir Modo Palco' }).click();
    await computer.getByRole('button', { name: 'Editar', exact: true }).click();
    await computer
      .locator('.panel-grid .fader-card')
      .first()
      .getByRole('button', { name: 'Configurar fader' })
      .click();
    await computer.getByLabel('Nome', { exact: true }).fill('Voz principal');
    await computer.getByRole('button', { name: 'Usar cor #f8b84e' }).click();
    await computer.getByLabel('Canal MIDI').fill('2');
    await computer.getByRole('button', { name: 'Fader', exact: true }).click();
    await expect(mobile.locator('.stage-lane-fader')).toHaveCount(9);
    await expect(secondMobile.locator('.stage-lane-fader')).toHaveCount(9);
    await expect(mobile.getByRole('slider', { name: 'Voz principal' })).toBeVisible();
    await expect(secondMobile.getByRole('slider', { name: 'Voz principal' })).toBeVisible();
    await expect(mobile.locator('.stage-lane-fader .fader-card').first()).toHaveAttribute(
      'style',
      /#f8b84e/i,
    );
    const desktopCards = computer.locator('.panel-grid > .fader-card');
    const originalOrder = await desktopCards.evaluateAll((elements) =>
      elements.map((element) => element.dataset.controlId),
    );
    const handle = await desktopCards.nth(0).locator('.drag-handle').boundingBox();
    const source = await desktopCards.nth(0).boundingBox();
    const target = await desktopCards.nth(2).boundingBox();
    await computer.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await computer.mouse.down();
    await computer.mouse.move(
      handle.x + handle.width / 2 + target.x + target.width / 2 - (source.x + source.width / 2),
      handle.y + handle.height / 2 + target.y + target.height / 2 - (source.y + source.height / 2),
      { steps: 10 },
    );
    await computer.mouse.up();
    const stageIds = (page) =>
      page
        .locator('.stage-lane-fader .fader-card')
        .evaluateAll((elements) => elements.map((element) => element.dataset.controlId));
    const desktopIds = () =>
      desktopCards.evaluateAll((elements) => elements.map((element) => element.dataset.controlId));
    expect(await desktopIds()).not.toEqual(originalOrder);
    await expect.poll(async () => stageIds(mobile)).toEqual(await desktopIds());
    await expect.poll(async () => stageIds(secondMobile)).toEqual(await desktopIds());
    await computer.getByRole('button', { name: 'Tocar', exact: true }).click();
    const beforeChannelMove = sentMidi.length;
    await mobile.getByRole('slider', { name: 'Voz principal' }).focus();
    await mobile.keyboard.press('Home');
    await expect
      .poll(() => sentMidi.slice(beforeChannelMove).some((bytes) => bytes[0] === 0xb1))
      .toBe(true);
    await expect
      .poll(async () =>
        computer.evaluate(
          async (token) =>
            (await (await fetch('/api/status', { headers: { 'X-FaderDeck-Token': token } })).json())
              .connectedMobileClients,
          bridge.getToken(),
        ),
      )
      .toBe(2);
    await mobile.close();
    await expect(computer.locator('.fd-connection-indicator')).toHaveText('Celular conectado');
    await secondMobile.close();
    await expect(computer.locator('.fd-connection-indicator')).toHaveText(
      'Nenhum celular conectado',
    );
    await expect(computer.getByText('Dispositivo conectado')).toHaveCount(0, { timeout: 5000 });
    const newSocket = new Promise((resolve) => computer.once('websocket', resolve));
    bridge.rotateToken();
    const reconnected = await newSocket;
    expect(new URL(reconnected.url()).searchParams.get('token')).toBe(bridge.getToken());
    await expect(computer.getByRole('button', { name: 'Abrir configurações MIDI' })).toContainText(
      'Conectado',
    );
    const beforeReconnectMove = sentMidi.length;
    await computer.getByRole('slider', { name: 'Voz principal' }).focus();
    await computer.keyboard.press('End');
    await expect.poll(() => sentMidi.length).toBeGreaterThan(beforeReconnectMove);
    await expect
      .poll(() =>
        computer.evaluate(async (token) => {
          const response = await fetch('/api/layout', {
            headers: { 'X-FaderDeck-Token': token },
          });
          const shared = await response.json();
          return shared.pages[0].controls.find((control) => control.id === 'legacy-pad');
        }, bridge.getToken()),
      )
      .toMatchObject(savedPad);

    layout.pages[0].controls = [savedPad];
    await computer.locator('input[type=file]').setInputFiles({
      name: 'pads-only.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(layout)),
    });
    await expect(computer.getByText('Este painel começa em branco')).toBeVisible();
    await expect(computer.locator('.pad-card')).toHaveCount(0);
    await computer.getByRole('button', { name: 'Palco', exact: true }).click();
    await expect(computer.getByText('Este painel começa em branco')).toBeVisible();
    await expect(computer.locator('.stage-pad-panel')).toHaveCount(0);
    await computer.locator('.stage-exit-handle').click();
    await computer.getByRole('button', { name: 'Adicionar primeiro fader' }).click();
    await expect(computer.locator('.fader-card')).toHaveCount(1);
    await computer.getByRole('button', { name: 'Mais opções' }).click();
    const padOnlyDownload = computer.waitForEvent('download');
    await computer.getByRole('button', { name: 'Exportar JSON' }).last().click();
    const reexported = JSON.parse(fs.readFileSync(await (await padOnlyDownload).path(), 'utf8'));
    expect(
      reexported.pages[0].controls.find((control) => control.id === 'legacy-pad'),
    ).toMatchObject(savedPad);
  } finally {
    await desktop.close();
    await phone.close();
    await tablet.close();
  }
});
