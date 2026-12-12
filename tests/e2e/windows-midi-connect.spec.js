'use strict';

/* global document, window */
const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { installDesktopOverlay } = require('./overlay-fixture.cjs');

async function setup(page, { allowed = true, available = false, platform = 'win32' } = {}) {
  await page.route('**/api/**', (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/account/status') {
      return route.fulfill({
        json: {
          session: { authenticated: allowed },
          entitlement: { allowed, kind: allowed ? 'trial' : 'none' },
        },
      });
    }
    if (pathname === '/api/pairing') {
      return route.fulfill({
        json: {
          ip: '192.168.1.1',
          url: 'http://192.168.1.1:8788/#bridgeToken=test',
          qr: 'data:image/png;base64,AA==',
          addresses: [],
        },
      });
    }
    if (pathname === '/api/ports') {
      return route.fulfill({
        json: { outputs: [{ index: -2, name: 'FaderDeck (virtual)' }], outputIndex: -2 },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/');
  await page.setContent(
    '<!doctype html><html><head></head><body><button class="midi-status-pill">MIDI</button></body></html>',
  );
  await page.evaluate(
    ({ allowed, available, platform }) => {
      window.faderDeckApiFetch = window.fetch.bind(window);
      window.testMidi = { available, calls: 0, selected: '', opened: false, allowed };
      window.faderDeckMidi = {
        platform,
        async status() {
          window.testMidi.calls++;
          return {
            outputs: window.testMidi.available
              ? [
                  { index: 0, name: 'loopMIDI Port' },
                  { index: 1, name: 'Outro MIDI' },
                ]
              : [],
            outputIndex: window.testMidi.selected === 'Outro MIDI' ? 1 : 0,
            outputName: window.testMidi.available
              ? window.testMidi.selected || 'loopMIDI Port'
              : '',
          };
        },
        async selectOutput(name) {
          window.testMidi.selected = name;
        },
        async openLoopMidi() {
          window.testMidi.opened = true;
        },
      };
    },
    { allowed, available, platform },
  );
  await installDesktopOverlay(page);
  await expect(page.locator('#fd-account-status')).toBeVisible();
}

test('desktop quick guide opens the local DAW guide by keyboard and closes from the frame', async ({
  page,
}) => {
  await setup(page);
  await page.route('**/guia-midi-windows.html', (route) =>
    route.fulfill({ path: path.resolve(__dirname, '../../client/guia-midi-windows.html') }),
  );
  await page.route('**/guia-assets/*', (route) =>
    route.fulfill({
      path: path.resolve(
        __dirname,
        '../../client/guia-assets',
        path.basename(new URL(route.request().url()).pathname),
      ),
    }),
  );
  await page.evaluate(() => {
    const rail = window.document.createElement('div');
    rail.className = 'page-rail';
    rail.innerHTML = '<div class="rail-footer">Guia rápido e MIDI Learn</div>';
    window.document.body.appendChild(rail);
  });
  const opener = page.getByRole('button', { name: 'Guia rápido e MIDI Learn' });
  await expect(opener).toBeVisible();
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Guia rápido e MIDI Learn' });
  await expect(dialog).toBeVisible();
  const guide = page.frameLocator('iframe[title="Guia rápido e MIDI Learn"]');
  await expect(guide.getByRole('heading', { name: 'Kontakt' })).toBeVisible();
  await expect(guide.locator('#kontakt')).toContainText('ANTES');
  for (const section of ['#kontakt', '#churchdaw']) {
    for (const image of await guide.locator(`${section} img`).all()) {
      await image.scrollIntoViewIfNeeded();
      await expect(image).toHaveJSProperty('complete', true);
      expect(await image.evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
    }
  }
  await guide.locator('#kontakt a, #download a').first().focus();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test('published guide loads the ChurchDAW and Kontakt screenshots', async ({ page }) => {
  await page.goto('/guia-midi-windows.html#kontakt');
  await expect(page.locator('#kontakt')).toContainText('ANTES');
  for (const section of ['#kontakt', '#churchdaw']) {
    for (const image of await page.locator(`${section} img`).all()) {
      await image.scrollIntoViewIfNeeded();
      await expect(image).toHaveJSProperty('complete', true);
      expect(await image.evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
    }
  }
});

test('Windows MIDI indicator opens connection directly and selects an available output', async ({
  page,
}) => {
  await setup(page, { available: true });
  await page.locator('.midi-status-pill').click();
  await expect(page.getByRole('dialog', { name: 'Conectar celular' })).toBeVisible();
  await expect(page.locator('.fdqr-access')).toHaveCount(0);
  await expect(page.getByLabel('Saída MIDI')).toHaveValue('0');
  await expect(page.getByAltText('QR para conectar o celular')).toBeVisible();
  await expect(page.getByText('Passo 1:', { exact: false })).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Conectar celular', exact: true })).toBeVisible();
  await expect(page.locator('.fdqr-midi-connected')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Trocar porta' })).toHaveCount(0);
  await expect(page.locator('[data-midi-select]')).toBeVisible();
  const card = page.getByRole('dialog', { name: 'Conectar celular' });
  expect(await card.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
  await page.locator('[data-midi-select]').selectOption({ label: 'Outro MIDI' });
  await expect(page.locator('[data-midi-feedback]')).toHaveText('Alterada ✓');
  await expect(page.locator('[data-midi-select]')).toHaveValue('1');
  expect(await page.evaluate(() => window.testMidi.selected)).toBe('Outro MIDI');
  await expect(page.getByRole('button', { name: 'Aplicar', exact: true })).toHaveCount(0);
});

test('pairing remembers USB mode and updates the local QR as tethering appears', async ({
  page,
}) => {
  await setup(page, { available: true });
  let usbConnected = false;
  await page.route('**/api/pairing*', async (route) => {
    const url = new URL(route.request().url());
    const addresses = [
      { address: '192.168.1.4', interface: 'Wi-Fi', type: 'lan' },
      ...(usbConnected ? [{ address: '192.168.42.2', interface: 'RNDIS', type: 'usb' }] : []),
    ];
    const requested = url.searchParams.get('address');
    if (requested && !addresses.some((item) => item.address === requested)) {
      return route.fulfill({
        status: 409,
        json: { code: 'ADDRESS_UNAVAILABLE', error: 'Endereço indisponível' },
      });
    }
    const mode = url.searchParams.get('mode');
    const preferredAddress =
      mode === 'usb' ? (usbConnected ? '192.168.42.2' : '127.0.0.1') : '192.168.1.4';
    const ip = requested || preferredAddress;
    return route.fulfill({
      json: {
        ip,
        port: 8788,
        url: `http://${ip}:8788/#bridgeToken=test`,
        qr: 'data:image/png;base64,AA==',
        addresses,
      },
    });
  });
  await page.locator('.midi-status-pill').click();
  await expect(page.locator('.fdqr-url')).toContainText('192.168.1.4:8788');
  for (const details of await page.locator('[data-pairing] details').all())
    await expect(details).toHaveJSProperty('open', false);
  await page.locator('input[name="fdqr-pairing-mode"][value="usb"]').check();
  await expect(page.locator('[data-network-status]')).toContainText('Aguardando');
  await expect(page.getByRole('button', { name: 'Copiar link' })).toBeHidden();
  usbConnected = true;
  await expect(page.locator('[data-network-status]')).toContainText('Conexão USB provável', {
    timeout: 10000,
  });
  await expect(page.locator('.fdqr-url')).toContainText('192.168.42.2:8788');
  await expect(page.getByRole('button', { name: 'Copiar link' })).toBeVisible();
  const select = page.locator('[data-network]');
  await page.locator('.fdqr-network-details summary').click();
  await expect(select).toHaveValue('192.168.42.2');
  usbConnected = false;
  await page.getByRole('button', { name: 'Procurar conexão' }).click();
  await expect(page.locator('[data-network-status]')).toContainText('Aguardando');
  await expect(page.locator('.fdqr-url')).toBeHidden();
  await page.getByRole('button', { name: 'Fechar', exact: true }).last().click();
  usbConnected = true;
  await page.locator('.midi-status-pill').click();
  await expect(page.locator('input[name="fdqr-pairing-mode"][value="usb"]')).toBeChecked();
  await expect(page.locator('.fdqr-url')).toContainText('192.168.42.2:8788');
});

test('unavailable Wi-Fi and MIDI selection failures are visible without a stale link', async ({
  page,
}) => {
  await setup(page, { available: true });
  await page.route('**/api/pairing*', (route) =>
    route.fulfill({
      json: {
        ip: '127.0.0.1',
        url: 'http://127.0.0.1:8788/#bridgeToken=test',
        qr: 'data:image/png;base64,AA==',
        addresses: [],
      },
    }),
  );
  await page.evaluate(() => {
    window.faderDeckMidi.selectOutput = async () => {
      throw new Error('porta indisponível');
    };
  });
  await page.locator('.midi-status-pill').click();
  await expect(page.locator('[data-network-status]')).toHaveText(
    'Sem conexão Wi-Fi ou rede local.',
  );
  await expect(page.getByRole('button', { name: 'Copiar link' })).toBeHidden();
  await page.getByLabel('Saída MIDI').selectOption({ label: 'Outro MIDI' });
  await expect(page.locator('.fdqr-status')).toContainText('porta indisponível');
  await expect(page.getByLabel('Saída MIDI')).toHaveValue('0');
});

test('MIDI confirmation is not shown when the selected output cannot be verified', async ({
  page,
}) => {
  await setup(page, { available: true });
  await page.evaluate(() => {
    const status = window.faderDeckMidi.status;
    window.faderDeckMidi.status = async () => {
      if (window.testMidi.selected) throw new Error('consulta indisponível');
      return status();
    };
  });
  await page.locator('.midi-status-pill').click();
  await page.getByLabel('Saída MIDI').selectOption({ label: 'Outro MIDI' });
  await expect(page.locator('.fdqr-status')).toContainText('consulta indisponível');
  await expect(page.locator('[data-midi-feedback]')).toBeEmpty();
});

test('administration remembers Wi-Fi or USB mode and keeps interface details collapsed', async ({
  page,
}) => {
  await setup(page);
  await page.route('**/api/pairing*', async (route) => {
    const url = new URL(route.request().url());
    const addresses = [
      { address: '192.168.1.4', interface: 'Wi-Fi', type: 'lan' },
      { address: '192.168.42.2', interface: 'RNDIS', type: 'usb' },
    ];
    const mode = url.searchParams.get('mode');
    const ip = url.searchParams.get('address') || (mode === 'usb' ? '192.168.42.2' : '192.168.1.4');
    await route.fulfill({
      json: {
        ip,
        port: 8788,
        url: `http://${ip}:8788/#bridgeToken=test`,
        qr: 'data:image/png;base64,AA==',
        addresses,
      },
    });
  });
  await page.setContent(
    require('node:fs').readFileSync(
      path.resolve(__dirname, '../../client/admin/index.html'),
      'utf8',
    ),
  );
  await page.evaluate(() => {
    window.faderDeckApiFetch = window.fetch.bind(window);
    document.querySelector('.bridge-tools').open = true;
  });
  await page.addScriptTag({ path: path.resolve(__dirname, '../../client/admin/bridge.js') });
  await expect(page.locator('input[name="pairing-mode"][value="wifi"]')).toBeChecked();
  await expect(page.locator('#pairing-qr')).toBeVisible();
  await expect(page.locator('.side > details').first()).toHaveJSProperty('open', false);
  await page.locator('input[name="pairing-mode"][value="usb"]').check();
  await expect(page.locator('#mobile-url')).toContainText('192.168.42.2:8788');
  await page.locator('details.network-details summary').click();
  await expect(page.locator('#pairing-network')).toHaveValue('192.168.42.2');
  await page.locator('input[name="pairing-mode"][value="wifi"]').check();
  await expect(page.locator('#mobile-url')).toContainText('192.168.1.4:8788');
});

test('pairing QR and controls stack on narrow screens and stay in separate columns on wide screens', async ({
  page,
}) => {
  await setup(page, { available: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.midi-status-pill').click();
  const layout = page.locator('.fdqr-pairing-layout');
  await expect(layout).toBeVisible();
  expect(
    await layout.evaluate(
      (element) => window.getComputedStyle(element).gridTemplateColumns.split(' ').length,
    ),
  ).toBe(1);
  const narrowQr = await page.locator('.fdqr-qr').boundingBox();
  const narrowControls = await page.locator('.fdqr-pairing-content').boundingBox();
  expect(narrowQr.y + narrowQr.height).toBeLessThanOrEqual(narrowControls.y + 1);
  const card = page.getByRole('dialog', { name: 'Conectar celular' });
  expect(await card.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
  await page.setViewportSize({ width: 900, height: 800 });
  expect(
    await layout.evaluate(
      (element) => window.getComputedStyle(element).gridTemplateColumns.split(' ').length,
    ),
  ).toBe(2);
  const wideQr = await page.locator('.fdqr-qr').boundingBox();
  const wideControls = await page.locator('.fdqr-pairing-content').boundingBox();
  expect(wideQr.x + wideQr.width).toBeLessThanOrEqual(wideControls.x + 1);
  await page.setViewportSize({ width: 1024, height: 600 });
  expect(await card.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
});

test('Windows detects the newly created loopMIDI port and stops polling', async ({ page }) => {
  await setup(page);
  await page.locator('.midi-status-pill').click();
  await expect(page.getByText('Passo 1:', { exact: false })).toBeVisible();
  await expect(page.getByText('Passo 2:', { exact: false })).toBeVisible();
  await expect(page.getByAltText('QR para conectar o celular')).toBeHidden();
  await page.getByRole('button', { name: 'Baixar loopMIDI' }).click();
  expect(await page.evaluate(() => window.testMidi.opened)).toBe(true);
  await page.evaluate(() => (window.testMidi.available = true));
  await expect(page.getByLabel('Saída MIDI')).toHaveValue('0', {
    timeout: 5000,
  });
  await expect(page.getByAltText('QR para conectar o celular')).toBeVisible();
  const calls = await page.evaluate(() => window.testMidi.calls);
  await page.waitForTimeout(1700);
  expect(await page.evaluate(() => window.testMidi.calls)).toBe(calls);
});

test('Windows allows manually selecting a physical output without a loopback port', async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    window.faderDeckMidi.status = async () => ({
      outputs: [{ index: 0, name: 'Synth' }],
      outputIndex: window.testMidi.selected ? 0 : -1,
      outputName: window.testMidi.selected,
    });
  });
  await page.locator('.midi-status-pill').click();
  await expect(page.getByText('Passo 1:', { exact: false })).toBeVisible();
  await page.getByLabel('Saída MIDI').selectOption({ label: 'Synth' });
  await expect(page.locator('[data-midi-feedback]')).toHaveText('Alterada ✓');
  await expect(page.getByLabel('Saída MIDI')).toHaveValue('0');
  await expect(page.getByAltText('QR para conectar o celular')).toBeVisible();
});

test('port setup remains available without login but pairing remains blocked', async ({ page }) => {
  await setup(page, { allowed: false });
  await page.locator('.midi-status-pill').click();
  await expect(page.getByRole('dialog', { name: 'Conectar celular' })).toBeVisible();
  await expect(page.locator('.fdqr-access')).toHaveCount(0);
  await expect(page.getByText(/Para ativar o pareamento e o MIDI/)).toBeVisible();
  await page.getByRole('button', { name: 'Fechar', exact: true }).last().click();
  const calls = await page.evaluate(() => window.testMidi.calls);
  await page.waitForTimeout(1700);
  expect(await page.evaluate(() => window.testMidi.calls)).toBe(calls);
  await page.locator('#fd-account-status').getByRole('button', { name: 'Entrar' }).click();
  await expect(page.locator('.fdqr-access')).toBeVisible();
});

test('macOS opens the QR without showing the Windows assistant', async ({ page }) => {
  await setup(page, { platform: 'darwin' });
  await page.locator('.midi-status-pill').click();
  await expect(page.getByAltText('QR para conectar o celular')).toBeVisible();
  await expect(page.getByText('Passo 1:', { exact: false })).toBeHidden();
  await expect(page.getByText('Saída MIDI automática: FaderDeck (virtual)')).toBeVisible();
  await expect(page.locator('[data-midi-select]')).toBeHidden();
  await page.getByRole('button', { name: 'Avançado' }).click();
  await expect(page.getByLabel('Saída MIDI')).toHaveValue('-2');
  expect(await page.evaluate(() => window.testMidi.calls)).toBe(0);
});

test('macOS applies a new output immediately while preserving the MIDI input', async ({ page }) => {
  await setup(page, { platform: 'darwin' });
  let outputIndex = -2;
  let selection;
  await page.route(/\/api\/ports(?:\/select)?$/, async (route) => {
    if (new URL(route.request().url()).pathname === '/api/ports/select') {
      selection = route.request().postDataJSON();
      outputIndex = selection.outputIndex;
      return route.fulfill({ json: {} });
    }
    return route.fulfill({
      json: {
        outputs: [
          { index: -2, name: 'FaderDeck (virtual)' },
          { index: 0, name: 'Synth' },
        ],
        outputIndex,
        inputIndex: 2,
      },
    });
  });
  await page.locator('.midi-status-pill').click();
  await page.getByRole('button', { name: 'Avançado' }).click();
  await page.getByLabel('Saída MIDI').selectOption({ label: 'Synth' });
  await expect(page.locator('[data-midi-feedback]')).toHaveText('Alterada ✓');
  expect(selection).toEqual({ outputIndex: 0, inputIndex: 2 });
  await expect(page.getByLabel('Saída MIDI')).toHaveValue('0');
});
