'use strict';

/* global window, location */
const { test, expect } = require('@playwright/test');
const http = require('node:http');
const path = require('node:path');
const { generateKeyPairSync, sign } = require('node:crypto');
const { createHttpHandler } = require('../../bridge/http-router.cjs');
const { createWebSocketGateway } = require('../../bridge/websocket-gateway.cjs');
const { createEntitlementService } = require('../../bridge/entitlement-service.cjs');
const { installDesktopOverlay } = require('./overlay-fixture.cjs');

const root = path.resolve(__dirname, '../..');

async function createFixture(entitlement, expired, overrides = {}) {
  const state = {
    entitlement,
    expired,
    sends: [],
    updateChecks: 0,
    selections: 0,
    checkouts: [],
    paymentReady: false,
    activations: 0,
  };
  let port = 0;
  let layout = { version: 0, pages: [], activePageId: '' };
  let initialized = false;
  let seedOwner = null;
  let gateway;
  const service = overrides.entitlementService || {
    async getEntitlement() {
      return state.entitlement;
    },
    getCachedEntitlement() {
      return state.entitlement;
    },
  };
  const midiManager = {
    hasOutput: () => true,
    send: (bytes) => state.sends.push(bytes),
    listPorts: () => ({ outputs: [], inputs: [] }),
    selectedOutputIndex: -1,
    selectedInputIndex: -1,
    selectPorts() {
      state.selections += 1;
      return {};
    },
  };
  const server = http.createServer(
    createHttpHandler({
      clientDir: path.join(root, 'client'),
      getPort: () => port,
      getLanPort: () => 0,
      getToken: () => 'test-token',
      getLayout: () => layout,
      setLayout: (value) => {
        layout = value;
      },
      setLayoutInitialized: (value) => {
        initialized = value;
      },
      getMidiManager: () => midiManager,
      getConnectionStatus: () => ({ clients: 0, remoteClients: 0, remoteAddresses: [] }),
      networkAddress: () => '127.0.0.1',
      networkAddresses: () => [],
      rotateToken() {},
      persistLayout: async () => {},
      broadcast: (message) => gateway.broadcast(message),
      entitlementService: service,
      activateOperationalBridge: async () => {
        state.activations += 1;
        return true;
      },
      supabaseClient: {
        isSupabaseConfigured: () => true,
        getCurrentSession:
          overrides.getCurrentSession ||
          (async () => ({ user: { id: 'user', email: 'user@example.com' } })),
        invokeEdgeFunction: async (name, body) => {
          if (name === 'trial-status') return { trial: {}, expired: state.expired };
          if (body.action === 'reconcile') {
            if (!state.paymentReady)
              throw Object.assign(new Error('Volte pelo botão Continuar no checkout.'), {
                status: 409,
                code: 'PAYMENT_DETAILS_REQUIRED',
              });
            state.entitlement = { allowed: true, kind: 'license', plan_code: 'solo_30' };
            return { paid: true };
          }
          state.checkouts.push(body.plan_type);
          return { checkout_url: 'https://checkout.infinitepay.io/test/link' };
        },
      },
      updateChecker: {
        checkForUpdate: async () => {
          state.updateChecks += 1;
          return {
            updateAvailable: true,
            latestVersion: '1.2.0',
            currentVersion: '1.0.7',
            releaseNotes: '',
            downloadUrl: 'https://github.com/Paylo4002ansatsu/FaderDeck/releases/latest',
          };
        },
      },
    }),
  );
  gateway = createWebSocketGateway({
    servers: [server],
    getToken: () => 'test-token',
    getLocalPort: () => port,
    layout: {
      get: () => layout,
      set: (value) => {
        layout = value;
      },
      isInitialized: () => initialized,
      setInitialized: (value) => {
        initialized = value;
      },
      getSeedOwner: () => seedOwner,
      setSeedOwner: (value) => {
        seedOwner = value;
      },
      payload: () => ({ type: 'layout', layout }),
    },
    scheduleLayoutSave() {},
    midiManager,
    entitlementService: service,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  return {
    state,
    url: `http://127.0.0.1:${port}/`,
    async close() {
      gateway.terminateAll();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function injectDesktopScripts(page, fixture) {
  await page.goto(fixture.url);
  await page.addScriptTag({ path: path.join(root, 'client/update-modal.js') });
  await installDesktopOverlay(page);
}

async function sendMidi(page, waitForError) {
  return page.evaluate(
    (shouldWaitForError) =>
      new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/ws?token=test-token`);
        const timeout = setTimeout(
          () => {
            socket.close();
            shouldWaitForError ? reject(new Error('Resposta MIDI ausente')) : resolve(null);
          },
          shouldWaitForError ? 2000 : 150,
        );
        socket.onopen = () => socket.send(JSON.stringify({ type: 'midi', data: [144, 60, 100] }));
        socket.onerror = () => {
          clearTimeout(timeout);
          reject(new Error('Falha ao conectar o WebSocket de teste'));
        };
        socket.onmessage = (event) => {
          const message = JSON.parse(event.data);
          if (message.type !== 'error') return;
          clearTimeout(timeout);
          socket.close();
          resolve(message);
        };
      }),
    waitForError,
  );
}

for (const kind of ['license', 'trial']) {
  test(`offline ${kind} restores the account and MIDI until its grace deadline`, async ({
    page,
  }) => {
    const day = 24 * 60 * 60 * 1000;
    const start = Date.parse('2026-11-26T12:00:00.000Z');
    let now = start;
    let offline = false;
    const keys = generateKeyPairSync('ed25519');
    const items = new Map();
    const storage = {
      getItem: async (key) => items.get(key) ?? null,
      setItem: async (key, value) => items.set(key, value),
      removeItem: async (key) => items.delete(key),
    };
    const session = {
      access_token: 'test-token',
      refresh_token: 'test-refresh',
      user: { id: 'user', email: 'user@example.com' },
    };
    const getSession = async () => {
      if (offline) throw Object.assign(new Error('offline'), { name: 'AuthRetryableFetchError' });
      return session;
    };
    const options = {
      storage,
      getSession,
      getSavedSession: async () => session,
      getDeviceHash: () => 'a'.repeat(64),
      wallNow: () => now,
      monotonicNow: () => 1000,
      verificationKey: keys.publicKey,
      validateLicense: async ({ nonce, device_hash: deviceId }) => {
        const payload = {
          allowed: true,
          kind,
          plan_code: kind === 'license' ? 'solo_30' : 'trial',
          server_time: new Date(start).toISOString(),
          issued_at: new Date(start).toISOString(),
          expires_at: kind === 'trial' ? new Date(start + 7 * day).toISOString() : null,
          offline_grace_until: new Date(start + (kind === 'trial' ? day : 7 * day)).toISOString(),
          license_id: kind === 'license' ? 'license' : null,
          device_id: deviceId,
          user_id: 'user',
          nonce,
        };
        const bytes = Buffer.from(JSON.stringify(payload));
        return {
          signed_entitlement: {
            payload: bytes.toString('base64url'),
            signature: sign(null, bytes, keys.privateKey).toString('base64url'),
          },
        };
      },
    };
    expect((await createEntitlementService(options).getEntitlement()).allowed).toBe(true);
    offline = true;
    now += (kind === 'trial' ? day : 7 * day) - 1;
    const fixture = await createFixture(null, false, {
      entitlementService: createEntitlementService(options),
      getCurrentSession: getSession,
    });
    await page.route('**/api/app/update-status', (route) =>
      route.fulfill({ json: { updateAvailable: false } }),
    );
    try {
      await injectDesktopScripts(page, fixture);
      await expect(page.locator('.fdqr-access')).toHaveCount(0);
      await expect(page.locator('#fd-account-status')).toBeVisible();
      expect(await sendMidi(page, false)).toBeNull();
      await expect.poll(() => fixture.state.sends).toEqual([[144, 60, 100]]);
      now += 1;
      await page.evaluate(() => window.__fdGetAccountStatus(true));
      await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
      await expect(page.locator('.fdqr-access')).toBeVisible();
      await expect(
        page.getByText('Conecte-se à internet para revalidar seu acesso.'),
      ).toBeVisible();
      expect(await sendMidi(page, true)).toMatchObject({ code: 'ENTITLEMENT_REQUIRED' });
    } finally {
      await fixture.close();
    }
  });
}

test('expired trial takes priority and the real gateway still blocks MIDI', async ({ page }) => {
  const fixture = await createFixture({ allowed: false, kind: 'none' }, true);
  try {
    await injectDesktopScripts(page, fixture);
    await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
    await expect(
      page.getByRole('heading', { name: 'Período de Avaliação Encerrado' }),
    ).toBeVisible();
    await expect.poll(() => fixture.state.updateChecks).toBe(1);
    await page.evaluate(() => window.__fdGetAccountStatus());
    await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.fdqr-access')).toHaveCount(0);
    expect(await sendMidi(page, true)).toMatchObject({
      type: 'error',
      code: 'ENTITLEMENT_REQUIRED',
    });
    expect(fixture.state.sends).toEqual([]);
    const response = await page.evaluate(async () => {
      const result = await fetch('/api/ports/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-FaderDeck-Token': 'test-token' },
        body: JSON.stringify({ token: 'test-token', outputIndex: 0, inputIndex: -1 }),
      });
      return { status: result.status, body: await result.json() };
    });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('ENTITLEMENT_REQUIRED');
    expect(fixture.state.selections).toBe(0);
  } finally {
    await fixture.close();
  }
});

test('expired user can buy, see payment errors and unlock MIDI after confirmation', async ({
  page,
  context,
}) => {
  const fixture = await createFixture(
    { allowed: false, kind: 'trial', code: 'TRIAL_EXPIRED' },
    true,
  );
  await context.route('https://checkout.infinitepay.io/**', (route) =>
    route.fulfill({ status: 200, body: 'Checkout de teste' }),
  );
  try {
    await injectDesktopScripts(page, fixture);
    await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
    await expect(page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Assinar Plano Multi (R$ 50)' })).toBeVisible();
    const popupPromise = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' }).click();
    const popup = await popupPromise;
    await popup.close();
    expect(fixture.state.checkouts).toEqual(['solo']);
    await page.getByRole('button', { name: 'Já assinei / Atualizar licença' }).click();
    await expect(page.getByText('Volte pelo botão Continuar no checkout.')).toBeVisible();
    expect(await sendMidi(page, true)).toMatchObject({ code: 'ENTITLEMENT_REQUIRED' });
    fixture.state.paymentReady = true;
    await page.getByRole('button', { name: 'Já assinei / Atualizar licença' }).click();
    await expect(page.locator('.fdqr-access')).toHaveCount(0);
    expect(fixture.state.activations).toBe(1);
    expect(await sendMidi(page, false)).toBeNull();
    await expect.poll(() => fixture.state.sends).toEqual([[144, 60, 100]]);
  } finally {
    await fixture.close();
  }
});

test('license refresh is available even when a trial could be started', async ({ page }) => {
  const fixture = await createFixture({ allowed: false, kind: 'none' }, false);
  await page.route('**/api/account/status', (route) =>
    route.fulfill({
      json: {
        session: { authenticated: true, email: 'u***@e***.com' },
        entitlement: { allowed: false, kind: 'none' },
        trial_available: true,
        trial_expired: false,
      },
    }),
  );
  await page.route('**/api/account/payment/reconcile', (route) =>
    route.fulfill({
      json: {
        session: { authenticated: true, email: 'u***@e***.com' },
        entitlement: { allowed: true, kind: 'license', plan_code: 'solo_30' },
      },
    }),
  );
  try {
    await injectDesktopScripts(page, fixture);
    await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
    await expect(
      page.getByRole('button', { name: 'Iniciar teste grátis de 7 dias' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Já assinei / Atualizar licença' }).click();
    await expect(page.locator('.fdqr-access')).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test('waits for the account response before displaying an available update', async ({ page }) => {
  const fixture = await createFixture({ allowed: false, kind: 'none' }, true);
  let releaseStatus;
  const gate = new Promise((resolve) => {
    releaseStatus = resolve;
  });
  await page.route('**/api/account/status', async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await injectDesktopScripts(page, fixture);
    await expect.poll(() => fixture.state.updateChecks).toBe(1);
    await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
    releaseStatus();
    await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
    await expect(
      page.getByRole('heading', { name: 'Período de Avaliação Encerrado' }),
    ).toBeVisible();
    await page.evaluate(() => window.__fdGetAccountStatus());
    await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
  } finally {
    releaseStatus();
    await fixture.close();
  }
});

test('does not open the update when the account cannot be checked', async ({ page }) => {
  const fixture = await createFixture({ allowed: true, kind: 'trial' }, false);
  await page.route('**/api/account/status', (route) =>
    route.fulfill({ status: 503, json: { error: 'Indisponível' } }),
  );
  try {
    await injectDesktopScripts(page, fixture);
    await expect(
      page.getByText('Não foi possível consultar a conta.', { exact: false }),
    ).toBeVisible();
    await expect.poll(() => fixture.state.updateChecks).toBe(1);
    await page.evaluate(() => window.__fdGetAccountStatus());
    await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test('displays the desktop version in the account indicator after status refreshes', async ({
  page,
}) => {
  const fixture = await createFixture({ allowed: true, kind: 'trial' }, false);
  try {
    await page.goto(fixture.url);
    await page.evaluate(() => {
      window.__fdDesktopVersion = '1.0.10';
    });
    await installDesktopOverlay(page);
    const version = page.getByLabel('Versão do FaderDeck 1.0.10');
    await expect(version).toHaveText('v1.0.10');
    await page.evaluate(() => window.__fdGetAccountStatus(true));
    await expect(version).toHaveCount(1);
    await expect(version).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test('an outdated account opens only one mandatory update even without a GitHub update', async ({
  page,
}) => {
  const fixture = await createFixture({ allowed: false, kind: 'none' }, false);
  await page.route('**/api/app/update-status', (route) =>
    route.fulfill({ json: { updateAvailable: false } }),
  );
  await page.route('**/api/account/status', (route) =>
    route.fulfill({
      json: {
        app_outdated: true,
        current_version: '1.0.7',
        min_supported_version: '1.2.0',
        session: { authenticated: true },
        entitlement: { allowed: false },
      },
    }),
  );
  try {
    await injectDesktopScripts(page, fixture);
    await expect(page.locator('.fd-update-overlay')).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'FaderDeck 1.2.0' })).toBeVisible();
    await expect(page.locator('.fdqr-access')).toHaveCount(0);
    await page.evaluate(() => window.__fdGetAccountStatus(true));
    await expect(page.locator('.fd-update-overlay')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.fd-update-overlay')).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test('a validation failure is not presented as an expired trial', async ({ page }) => {
  const fixture = await createFixture(
    {
      allowed: false,
      kind: 'none',
      reason: 'server_validation_failed',
      message: 'Não foi possível verificar sua licença no servidor. Tente novamente.',
    },
    true,
  );
  try {
    await injectDesktopScripts(page, fixture);
    await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
    await expect(
      page.getByText('Não foi possível verificar sua licença no servidor. Tente novamente.'),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Período de Avaliação Encerrado' })).toHaveCount(
      0,
    );
    await expect(page.getByText('Seu acesso expirou.', { exact: false })).toHaveCount(0);
    await page.getByRole('button', { name: 'Já assinei / Atualizar licença' }).click();
    await expect(
      page.getByText('Não foi possível verificar sua licença no servidor. Tente novamente.'),
    ).toBeVisible();
    expect(fixture.state.activations).toBe(0);
  } finally {
    await fixture.close();
  }
});

for (const entitlement of [
  { allowed: true, kind: 'trial' },
  { allowed: true, kind: 'license', plan_code: 'solo_30' },
  { allowed: true, kind: 'license', plan_code: 'multi_50' },
]) {
  test(`continuing dismisses only the update for ${entitlement.plan_code || entitlement.kind}`, async ({
    page,
  }) => {
    const fixture = await createFixture(entitlement, entitlement.kind === 'license');
    const accountPosts = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/account/'))
        accountPosts.push(request.url());
    });
    try {
      await injectDesktopScripts(page, fixture);
      const update = page.locator('.fd-update-overlay');
      await expect(update.getByText('NOVA VERSÃO DISPONÍVEL')).toBeVisible();
      await update.getByRole('button', { name: 'Continuar na versão atual' }).click();
      await expect(update).toHaveCount(0);
      await expect(page.locator('.fdqr-access')).toHaveCount(0);
      expect(accountPosts).toEqual([]);
      expect(await sendMidi(page, false)).toBeNull();
      await expect.poll(() => fixture.state.sends).toEqual([[144, 60, 100]]);
    } finally {
      await fixture.close();
    }
  });
}

test('a later denial removes the update and displays the expired-trial lock', async ({ page }) => {
  const fixture = await createFixture({ allowed: true, kind: 'trial' }, false);
  try {
    await injectDesktopScripts(page, fixture);
    await expect(page.locator('.fd-update-overlay')).toBeVisible();
    fixture.state.entitlement = { allowed: false, kind: 'none' };
    fixture.state.expired = true;
    await page.evaluate(() => window.__fdGetAccountStatus(true));
    await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
    await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
    await expect(
      page.getByRole('heading', { name: 'Período de Avaliação Encerrado' }),
    ).toBeVisible();
    expect(await sendMidi(page, true)).toMatchObject({ code: 'ENTITLEMENT_REQUIRED' });
    expect(fixture.state.sends).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test('revocation replaces an open account dialog after device activation', async ({ page }) => {
  const fixture = await createFixture(
    { allowed: false, kind: 'license', code: 'DEVICE_REACTIVATION_REQUIRED' },
    false,
  );
  await page.route('**/api/account/devices/activate', (route) => {
    fixture.state.entitlement = { allowed: true, kind: 'license', plan_code: 'solo_30' };
    return route.fulfill({
      json: {
        session: { authenticated: true, email: 'user@example.com' },
        entitlement: fixture.state.entitlement,
      },
    });
  });
  try {
    await injectDesktopScripts(page, fixture);
    await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
    await page.getByRole('button', { name: 'Reativar este computador' }).click();
    await expect(page.getByText('Sua licença está ativa.')).toBeVisible();
    await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
    fixture.state.entitlement = { allowed: false, kind: 'none' };
    fixture.state.expired = true;
    await page.evaluate(() => window.__fdGetAccountStatus(true));
    await expect(
      page.getByRole('heading', { name: 'Período de Avaliação Encerrado' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.fdqr-access')).toHaveCount(0);
    await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test('a pending update appears after activating a device and closing the account dialog', async ({
  page,
}) => {
  const fixture = await createFixture(
    { allowed: false, kind: 'license', code: 'DEVICE_REACTIVATION_REQUIRED' },
    false,
  );
  await page.route('**/api/account/devices/activate', (route) => {
    fixture.state.entitlement = { allowed: true, kind: 'license', plan_code: 'solo_30' };
    return route.fulfill({
      json: {
        session: { authenticated: true, email: 'user@example.com' },
        entitlement: fixture.state.entitlement,
      },
    });
  });
  try {
    await injectDesktopScripts(page, fixture);
    await expect.poll(() => fixture.state.updateChecks).toBe(1);
    await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
    await page.getByRole('button', { name: 'Reativar este computador' }).click();
    await expect(page.getByText('Sua licença está ativa.')).toBeVisible();
    await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.fd-update-overlay')).toBeVisible();
    await page.getByRole('button', { name: 'Continuar na versão atual' }).click();
    expect(await sendMidi(page, false)).toBeNull();
    await expect.poll(() => fixture.state.sends).toEqual([[144, 60, 100]]);
  } finally {
    await fixture.close();
  }
});

test('the update waits until the pairing dialog closes', async ({ page }) => {
  const fixture = await createFixture({ allowed: true, kind: 'trial' }, false);
  let releaseUpdate;
  const gate = new Promise((resolve) => {
    releaseUpdate = resolve;
  });
  await page.route('**/api/app/update-status', async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await injectDesktopScripts(page, fixture);
    await page.evaluate(() => window.__fdShowQr());
    await expect(page.getByRole('dialog', { name: 'Conectar celular' })).toBeVisible();
    releaseUpdate();
    await expect.poll(() => fixture.state.updateChecks).toBe(1);
    await page.evaluate(() => window.__fdGetAccountStatus());
    await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
    await page.locator('.fdqr-card [data-close]').click();
    await expect(page.locator('.fd-update-overlay')).toBeVisible();
  } finally {
    releaseUpdate();
    await fixture.close();
  }
});

test('a late pairing response cannot close or replace the expired-trial lock', async ({ page }) => {
  const fixture = await createFixture({ allowed: true, kind: 'trial' }, false);
  let releasePairing;
  const gate = new Promise((resolve) => {
    releasePairing = resolve;
  });
  await page.route('**/api/pairing', async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await injectDesktopScripts(page, fixture);
    await expect(page.locator('.fd-update-overlay')).toBeVisible();
    await page.getByRole('button', { name: 'Continuar na versão atual' }).click();
    await page.evaluate(() => {
      window.__fdShowQr();
    });
    await expect(page.getByRole('dialog', { name: 'Conectar celular' })).toBeVisible();
    fixture.state.entitlement = { allowed: false, kind: 'none' };
    fixture.state.expired = true;
    await page.evaluate(() => window.__fdGetAccountStatus(true));
    await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
    releasePairing();
    await expect(
      page.getByRole('heading', { name: 'Período de Avaliação Encerrado' }),
    ).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Conectar celular' })).toHaveCount(0);
  } finally {
    releasePairing();
    await fixture.close();
  }
});
