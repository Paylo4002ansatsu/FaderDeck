'use strict';

/* global window */
const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { installDesktopOverlay } = require('./overlay-fixture.cjs');

const root = path.resolve(__dirname, '../..');

for (const hasHistory of [false, true]) {
  test(`desktop opens ${hasHistory ? 'login' : 'signup'} according to device history`, async ({
    page,
  }) => {
    await page.route('**/api/**', (route) =>
      route.fulfill({
        json: {
          session: { authenticated: false },
          has_logged_in_before: hasHistory,
          entitlement: { allowed: false },
          supabase_configured: true,
        },
      }),
    );
    await page.goto('/');
    await page.setContent(
      '<!doctype html><html><body><main id="root">Conteúdo</main></body></html>',
    );
    await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
    await installDesktopOverlay(page);
    await expect(
      page.getByRole('tab', { name: hasHistory ? 'Entrar' : 'Criar conta', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#root')).toBeHidden();
    await page
      .getByRole('tab', { name: hasHistory ? 'Criar conta' : 'Entrar', exact: true })
      .click();
    await expect(
      page.getByRole('tab', { name: hasHistory ? 'Criar conta' : 'Entrar', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(page.locator('.fdqr-access')).toBeVisible();
  });
}

test('desktop unlocks the interface after successful login', async ({ page }) => {
  let authenticated = false;
  await page.route('**/api/**', (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/account/login') authenticated = true;
    return route.fulfill({
      json: {
        session: { authenticated, email: authenticated ? 'u***@e***.com' : null },
        entitlement: { allowed: authenticated, kind: authenticated ? 'license' : 'none' },
        supabase_configured: true,
        has_logged_in_before: true,
      },
    });
  });
  await page.goto('/');
  await page.setContent('<!doctype html><html><body><main id="root">Conteúdo</main></body></html>');
  await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
  await installDesktopOverlay(page);
  await page.locator('#fdqr-account-email').fill('user@example.com');
  await page.locator('#fdqr-account-password').fill('abc12345');
  await page.getByRole('button', { name: 'Entrar no FaderDeck' }).click();
  await expect(page.locator('#root')).toBeVisible();
  await expect(page.locator('.fdqr-access')).toHaveCount(0);
});

test('a pending pairing request cannot reopen the interface after logout', async ({ page }) => {
  let releaseStatus;
  const gate = new Promise((resolve) => {
    releaseStatus = resolve;
  });
  let statusCalls = 0;
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/account/logout') {
      return route.fulfill({
        json: { session: { authenticated: false }, entitlement: { allowed: false } },
      });
    }
    if (pathname === '/api/account/status' && ++statusCalls > 1) await gate;
    return route.fulfill({
      json: {
        session: { authenticated: true },
        entitlement: { allowed: true, kind: 'license' },
      },
    });
  });
  await page.goto('/');
  await page.setContent('<!doctype html><html><body><main id="root">Conteúdo</main></body></html>');
  await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
  await installDesktopOverlay(page);
  await expect(page.getByRole('button', { name: 'Sair', exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.testPendingPairing = window.__fdShowQr();
  });
  await expect.poll(() => statusCalls).toBe(2);
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Entrar no FaderDeck' })).toBeEnabled();
  releaseStatus();
  await page.evaluate(() => window.testPendingPairing);
  await expect(page.locator('#root')).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Conectar celular' })).toHaveCount(0);
  await expect(page.locator('.fdqr-access')).toBeVisible();
});

for (const entry of ['indicator', 'account modal']) {
  test(`desktop logout from ${entry} locks the UI immediately and permits retry`, async ({
    page,
  }) => {
    let releaseLogout;
    const gate = new Promise((resolve) => {
      releaseLogout = resolve;
    });
    let logoutAttempts = 0;
    await page.route('**/api/**', async (route) => {
      if (new URL(route.request().url()).pathname === '/api/account/logout') {
        logoutAttempts += 1;
        if (logoutAttempts === 1) {
          await gate;
          return route.fulfill({ status: 500, json: { error: 'Erro ao sair.' } });
        }
        return route.fulfill({
          json: {
            session: { authenticated: false },
            has_logged_in_before: true,
            entitlement: { allowed: false },
            supabase_configured: true,
          },
        });
      }
      return route.fulfill({
        json: {
          session: { authenticated: true, email: 'u***@e***.com' },
          entitlement: { allowed: true, kind: 'license' },
          supabase_configured: true,
        },
      });
    });
    await page.goto('/');
    await page.setContent(
      '<!doctype html><html><body><main id="root">Conteúdo<div class="modal-backdrop"></div></main></body></html>',
    );
    await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
    await installDesktopOverlay(page);
    await page.locator('.modal-backdrop').evaluate((backdrop) => {
      backdrop.addEventListener('mousedown', () => backdrop.remove());
    });
    if (entry === 'account modal') {
      await page.getByRole('button', { name: 'Conta', exact: true }).click();
      await page.getByRole('button', { name: 'Trocar de conta' }).click();
    } else {
      await page.getByRole('button', { name: 'Sair', exact: true }).click();
    }
    await expect(page.locator('#root')).toBeHidden();
    await expect(page.locator('.modal-backdrop')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Entrar no FaderDeck' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.locator('.fdqr-access')).toBeVisible();
    releaseLogout();
    await expect(page.getByText('Não foi possível encerrar a sessão: Erro ao sair.')).toBeVisible();
    await page.evaluate(() => window.__fdGetAccountStatus(true));
    await expect(page.locator('#root')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Entrar no FaderDeck' })).toBeDisabled();
    await page.getByRole('button', { name: 'Tentar sair novamente' }).click();
    await expect(page.getByRole('button', { name: 'Entrar no FaderDeck' })).toBeEnabled();
    await expect(page.getByRole('tab', { name: 'Entrar', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.locator('#root')).toBeHidden();
  });
}

for (const view of ['desktop', 'administration']) {
  for (const outcome of ['new account', 'duplicate', 'email failure']) {
    test(`${view} signup handles ${outcome}`, async ({ page }) => {
      const calls = [];
      await page.route('**/api/**', async (route) => {
        const request = route.request();
        const pathname = new URL(request.url()).pathname;
        if (pathname === '/api/pairing') {
          return route.fulfill({
            json: { url: 'https://localhost/#bridgeToken=test', addresses: [] },
          });
        }
        if (pathname === '/api/ports') {
          return route.fulfill({
            json: { outputs: [], inputs: [], outputIndex: -1, inputIndex: -1 },
          });
        }
        if (pathname === '/api/account/signup' || pathname === '/api/account/signup/resend') {
          calls.push({ path: pathname, body: request.postDataJSON() });
        }
        if (pathname === '/api/account/signup' && outcome === 'duplicate') {
          return route.fulfill({
            status: 409,
            json: {
              code: 'USER_ALREADY_EXISTS',
              error: 'Este e-mail já possui uma conta cadastrada. Use a aba Entrar para acessar.',
            },
          });
        }
        if (pathname === '/api/account/signup' && outcome === 'email failure') {
          return route.fulfill({
            status: 502,
            json: {
              code: 'EMAIL_SEND_FAILED',
              error:
                'Não foi possível enviar o e-mail de confirmação agora. Aguarde alguns instantes e tente novamente.',
            },
          });
        }
        if (pathname === '/api/account/signup/resend') {
          return route.fulfill({ json: { message: 'Enviaremos um novo link de confirmação.' } });
        }
        return route.fulfill({
          json: {
            session: { authenticated: false },
            supabase_configured: true,
            confirmation_required: pathname === '/api/account/signup',
            entitlement: { allowed: false, kind: 'none' },
          },
        });
      });
      await page.goto('/');
      await page.setContent(
        view === 'desktop'
          ? '<!doctype html><html><head></head><body></body></html>'
          : require('node:fs').readFileSync(path.join(root, 'client/admin/index.html'), 'utf8'),
      );
      await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
      if (view === 'desktop') await installDesktopOverlay(page);
      else await page.addScriptTag({ path: path.join(root, 'client/admin/bridge.js') });
      await page
        .getByRole(view === 'desktop' ? 'tab' : 'button', { name: 'Criar conta', exact: true })
        .click();
      const email = page.locator(
        view === 'desktop' ? '#fdqr-account-email' : '#account-login-email',
      );
      const password = page.locator(
        view === 'desktop' ? '#fdqr-account-password' : '#account-login-password',
      );
      const confirm = page.locator(
        view === 'desktop' ? '#fdqr-account-password-confirm' : '#account-password-confirm',
      );
      await expect(page.getByRole('link', { name: 'Termos de Uso' })).toHaveAttribute(
        'href',
        'https://faderdeck.com.br/termos.html',
      );
      await expect(page.getByRole('link', { name: 'Política de Privacidade' })).toHaveAttribute(
        'target',
        '_blank',
      );
      await email.fill('new@example.com');
      await password.fill('short');
      await expect(
        page.getByText('A senha deve ter pelo menos 8 caracteres, com letras e números.'),
      ).toBeVisible();
      await password.fill('abcdefgh');
      await expect(
        page.getByText('A senha deve ter pelo menos 8 caracteres, com letras e números.'),
      ).toBeVisible();
      await password.fill('12345678');
      await expect(
        page.getByText('A senha deve ter pelo menos 8 caracteres, com letras e números.'),
      ).toBeVisible();
      await password.fill('abc12345');
      await confirm.fill('different-password');
      await expect(page.getByText('As senhas não coincidem.')).toBeVisible();
      expect(await confirm.evaluate((input) => input.checkValidity())).toBe(false);
      await confirm.fill('abc12345');
      expect(await confirm.evaluate((input) => input.checkValidity())).toBe(true);
      await page.getByRole('button', { name: 'Criar conta e testar grátis' }).click();
      if (outcome === 'duplicate') {
        await expect(page.getByText(/Este e-mail já possui uma conta cadastrada/)).toBeVisible();
      } else if (outcome === 'email failure') {
        await expect(
          page.getByText(
            'Não foi possível enviar o e-mail de confirmação agora. Aguarde alguns instantes e tente novamente.',
          ),
        ).toBeVisible();
        await expect(
          page.getByRole('button', { name: 'Criar conta e testar grátis' }),
        ).toBeVisible();
      } else {
        await expect(page.getByText(/new@example\.com/)).toBeVisible();
        await expect(page.getByText(/O link é válido por 24 horas/)).toBeVisible();
        await page.getByRole('button', { name: 'Reenviar e-mail', exact: true }).click();
        await expect(page.getByText(/O link é válido por 24 horas/)).toBeVisible();
        await page.getByRole('button', { name: 'Já confirmei / Entrar' }).click();
        expect(calls[1]).toEqual({
          path: '/api/account/signup/resend',
          body: { email: 'new@example.com' },
        });
      }
      if (outcome !== 'email failure') {
        await expect(page.getByRole('button', { name: 'Entrar no FaderDeck' })).toBeVisible();
      }
      await expect(email).toHaveValue('new@example.com');
      expect(calls[0]).toEqual({
        path: '/api/account/signup',
        body: { email: 'new@example.com', password: 'abc12345' },
      });
    });
  }
}

for (const view of ['desktop', 'administration']) {
  test(`${view} login offers confirmation resend and clears errors on editing`, async ({
    page,
  }) => {
    const calls = [];
    await page.route('**/api/**', async (route) => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      if (pathname === '/api/account/login') {
        return route.fulfill({
          status: 401,
          json: {
            code: 'EMAIL_NOT_CONFIRMED',
            error:
              'Seu e-mail ainda não foi confirmado. Abra o e-mail mais recente enviado pelo FaderDeck e clique no link de ativação.',
          },
        });
      }
      if (pathname === '/api/account/signup/resend') {
        calls.push(request.postDataJSON());
        return route.fulfill({ json: { message: 'Enviado.' } });
      }
      if (pathname === '/api/pairing') {
        return route.fulfill({
          json: { url: 'https://localhost/#bridgeToken=test', addresses: [] },
        });
      }
      if (pathname === '/api/ports') {
        return route.fulfill({
          json: { outputs: [], inputs: [], outputIndex: -1, inputIndex: -1 },
        });
      }
      return route.fulfill({
        json: {
          session: { authenticated: false },
          supabase_configured: true,
          entitlement: { allowed: false },
        },
      });
    });
    await page.goto('/');
    await page.setContent(
      view === 'desktop'
        ? '<!doctype html><html><head></head><body></body></html>'
        : require('node:fs').readFileSync(path.join(root, 'client/admin/index.html'), 'utf8'),
    );
    await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
    if (view === 'desktop') await installDesktopOverlay(page);
    else await page.addScriptTag({ path: path.join(root, 'client/admin/bridge.js') });
    if (view === 'desktop') await page.getByRole('tab', { name: 'Entrar', exact: true }).click();
    const email = page.locator(view === 'desktop' ? '#fdqr-account-email' : '#account-login-email');
    const password = page.locator(
      view === 'desktop' ? '#fdqr-account-password' : '#account-login-password',
    );
    await email.fill('user@example.com');
    await password.fill('password');
    await page.getByRole('button', { name: 'Entrar no FaderDeck' }).click();
    const alert = page
      .getByRole('status')
      .filter({ hasText: 'Seu e-mail ainda não foi confirmado' });
    await expect(alert).toBeVisible();
    await expect(alert).not.toContainText('E-mail ou senha incorretos');
    await alert.getByRole('button', { name: 'Reenviar e-mail de confirmação' }).click();
    await expect(page.getByText(/O link é válido por 24 horas/)).toBeVisible();
    expect(calls).toEqual([{ email: 'user@example.com' }]);
    await page.getByRole('button', { name: 'Entrar no FaderDeck' }).click();
    await expect(alert).toBeVisible();
    await password.fill('new-password');
    await expect(alert).toBeHidden();
    await page.getByRole('button', { name: 'Entrar no FaderDeck' }).click();
    await expect(alert).toBeVisible();
    await email.fill('other@example.com');
    await expect(alert).toBeHidden();
    await page.getByRole('button', { name: 'Entrar no FaderDeck' }).click();
    await expect(alert).toBeVisible();
    await page
      .getByRole(view === 'desktop' ? 'tab' : 'button', { name: 'Criar conta', exact: true })
      .click();
    await expect(alert).toBeHidden();
  });
}

test('desktop Solo transfer requires confirmation and activates the new computer', async ({
  page,
}) => {
  const machineId = 'a'.repeat(64);
  let removed = false;
  const status = () => ({
    session: { authenticated: true, email: 'a***@e***.com' },
    supabase_configured: true,
    trial_available: false,
    entitlement: removed
      ? { allowed: true, kind: 'license', plan_code: 'solo_30' }
      : {
          allowed: false,
          kind: 'license',
          plan_code: 'solo_30',
          code: 'DEVICE_LIMIT_REACHED',
          message: 'Limite de dispositivos atingido.',
          devices: [{ machineId, name: 'Computador anterior' }],
        },
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname === '/api/account/devices/transfer') {
      expect(request.postDataJSON()).toEqual({ machineId, confirmTransfer: true });
      removed = true;
    }
    return route.fulfill({ json: status() });
  });
  await page.goto('/');
  await page.setContent('<!doctype html><html><head></head><body></body></html>');
  await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
  await installDesktopOverlay(page);
  await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
  await expect(page.getByText('Computador anterior')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Fazer upgrade para Plano Multi (R$ 50)' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' })).toHaveCount(0);
  page.once('dialog', (dialog) => dialog.dismiss());
  await page
    .getByRole('button', { name: 'Trocar computador principal (disponível 1x a cada 90 dias)' })
    .click();
  expect(removed).toBe(false);
  page.once('dialog', (dialog) => dialog.accept());
  await page
    .getByRole('button', { name: 'Trocar computador principal (disponível 1x a cada 90 dias)' })
    .click();
  await expect(page.getByText('Sua licença está ativa.')).toBeVisible();
  await expect(page.getByText('Plano Individual — R$ 30 (1 dispositivo)')).toBeVisible();
});

test('desktop Solo cooldown hides transfer and shows the next date', async ({ page }) => {
  await page.route('**/api/**', (route) =>
    route.fulfill({
      json: {
        session: { authenticated: true, email: 'a***@e***.com' },
        supabase_configured: true,
        entitlement: {
          allowed: false,
          kind: 'license',
          plan_code: 'solo_30',
          code: 'DEVICE_LIMIT_REACHED',
          server_time: '2026-12-01T12:00:00Z',
          devices: [
            {
              machineId: 'a'.repeat(64),
              name: 'Computador anterior',
              transfer_available_at: '2027-03-01T12:00:00Z',
            },
          ],
        },
      },
    }),
  );
  await page.goto('/');
  await page.setContent('<!doctype html><html><head></head><body></body></html>');
  await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
  await installDesktopOverlay(page);
  await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
  await expect(page.getByText(/Transferência de dispositivo já utilizada/)).toContainText('2027');
  await expect(page.getByRole('button', { name: /Trocar computador principal/ })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Já fiz upgrade / Atualizar licença' }),
  ).toBeVisible();
});

test('administration requires confirmation before transferring a Solo device', async ({ page }) => {
  const machineId = 'b'.repeat(64);
  let removed = false;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/pairing') {
      return route.fulfill({ json: { url: 'https://localhost/#bridgeToken=test', addresses: [] } });
    }
    if (pathname === '/api/ports') {
      return route.fulfill({ json: { outputs: [], inputs: [], outputIndex: -1, inputIndex: -1 } });
    }
    if (pathname === '/api/account/devices/transfer') {
      expect(request.postDataJSON()).toEqual({ machineId, confirmTransfer: true });
      removed = true;
    }
    return route.fulfill({
      json: {
        session: { authenticated: true, email: 'a***@e***.com' },
        supabase_configured: true,
        entitlement: removed
          ? { allowed: true, kind: 'license', plan_code: 'solo_30' }
          : {
              allowed: false,
              kind: 'license',
              plan_code: 'solo_30',
              code: 'DEVICE_LIMIT_REACHED',
              message: 'Limite de dispositivos atingido.',
              devices: [{ machineId, name: 'Computador anterior' }],
            },
      },
    });
  });
  await page.goto('/');
  await page.setContent(
    require('node:fs').readFileSync(path.join(root, 'client/admin/index.html'), 'utf8'),
  );
  await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
  await page.addScriptTag({ path: path.join(root, 'client/admin/bridge.js') });
  await expect(page.getByText('Computador anterior')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' })).toBeHidden();
  page.once('dialog', (dialog) => dialog.accept());
  await page
    .getByRole('button', { name: 'Trocar computador principal (disponível 1x a cada 90 dias)' })
    .click();
  await expect(page.getByText('Sua licença está ativa.')).toBeVisible();
  await expect(page.getByText('Plano Individual — R$ 30 (1 dispositivo)')).toBeVisible();
});

for (const view of ['desktop', 'administration']) {
  test(`${view} requires explicit device reactivation`, async ({ page }) => {
    let activated = false;
    await page.route('**/api/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/api/pairing') {
        return route.fulfill({
          json: { url: 'https://localhost/#bridgeToken=test', addresses: [] },
        });
      }
      if (pathname === '/api/ports') {
        return route.fulfill({
          json: { outputs: [], inputs: [], outputIndex: -1, inputIndex: -1 },
        });
      }
      if (pathname === '/api/account/devices/activate') activated = true;
      return route.fulfill({
        json: {
          session: { authenticated: true, email: 'a***@e***.com' },
          supabase_configured: true,
          entitlement: activated
            ? { allowed: true, kind: 'license', plan_code: 'solo_30' }
            : {
                allowed: false,
                kind: 'license',
                code: 'DEVICE_REACTIVATION_REQUIRED',
                message: 'Este computador foi removido.',
              },
        },
      });
    });
    await page.goto('/');
    if (view === 'desktop') {
      await page.setContent('<!doctype html><html><head></head><body></body></html>');
      await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
      await installDesktopOverlay(page);
      await page.locator('#fd-account-status').getByRole('button', { name: 'Conta' }).click();
    } else {
      await page.setContent(
        require('node:fs').readFileSync(path.join(root, 'client/admin/index.html'), 'utf8'),
      );
      await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
      await page.addScriptTag({ path: path.join(root, 'client/admin/bridge.js') });
    }
    await page.getByRole('button', { name: 'Reativar este computador' }).click();
    await expect(page.getByText('Sua licença está ativa.')).toBeVisible();
    expect(activated).toBe(true);
  });
}

test('desktop overlay completes recovery and supports retry and changing email', async ({
  page,
}) => {
  const requests = [];
  let verifyFails = true;
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const body = route.request().postDataJSON();
    requests.push({ path: url.pathname, body });
    if (url.pathname === '/api/account/status') {
      return route.fulfill({
        json: { session: { authenticated: false }, supabase_configured: true },
      });
    }
    if (url.pathname.endsWith('/verify') && verifyFails) {
      verifyFails = false;
      return route.fulfill({ status: 401, json: { error: 'Código inválido ou expirado.' } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/');
  await page.setContent('<!doctype html><html><head></head><body></body></html>');
  await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
  await installDesktopOverlay(page);
  await page.getByRole('tab', { name: 'Entrar', exact: true }).click();

  await page.getByRole('button', { name: 'Esqueci minha senha' }).click();
  await page.getByLabel('E-MAIL').fill('first@example.com');
  await page.getByRole('button', { name: 'Enviar código de recuperação' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Código enviado' })).toHaveText(
    'Código enviado para first@example.com. Verifique sua caixa de entrada.',
  );
  await page.getByRole('button', { name: 'Reenviar código' }).click();
  await page.getByRole('button', { name: 'Alterar e-mail' }).click();
  await page.getByLabel('E-MAIL').fill('person@example.com');
  await page.getByRole('button', { name: 'Enviar código de recuperação' }).click();
  const codeInput = page.getByLabel('CÓDIGO DE VERIFICAÇÃO');
  await expect(codeInput).toHaveAttribute('maxlength', '8');
  await codeInput.fill('12345');
  expect(await codeInput.evaluate((input) => input.checkValidity())).toBe(false);
  await codeInput.fill('12345a');
  expect(await codeInput.evaluate((input) => input.checkValidity())).toBe(false);
  await codeInput.fill('01234567');
  await page.getByRole('button', { name: 'Validar código' }).click();
  await expect(page.getByText('Código inválido ou expirado.')).toBeVisible();
  await page.getByRole('button', { name: 'Validar código' }).click();
  await expect(page.getByRole('button', { name: 'Salvar nova senha' })).toBeVisible();
  await page.locator('#fdqr-reset-password').fill('abcdefgh');
  await page.locator('#fdqr-reset-password-confirm').fill('abcdefgh');
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(
    page.getByText('A senha deve ter pelo menos 8 caracteres, com letras e números.'),
  ).toBeVisible();
  await page.locator('#fdqr-reset-password').fill('password123');
  await page.locator('#fdqr-reset-password-confirm').fill('different123');
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(page.getByText('As senhas não coincidem.')).toBeVisible();
  await page.locator('#fdqr-reset-password-confirm').fill('password123');
  await page.locator('[aria-controls="fdqr-reset-password"]').click();
  await expect(page.locator('#fdqr-reset-password')).toHaveAttribute('type', 'text');
  await page.locator('[aria-controls="fdqr-reset-password"]').click();
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(page.getByRole('heading', { name: 'Bem-vindo de volta' })).toBeVisible();
  await expect(
    page.getByText('Senha alterada com sucesso! Entre com sua nova senha.'),
  ).toBeVisible();
  expect(requests.filter((item) => item.path.includes('reset-password'))).toEqual([
    { path: '/api/account/reset-password', body: { email: 'first@example.com' } },
    { path: '/api/account/reset-password', body: { email: 'first@example.com' } },
    { path: '/api/account/reset-password', body: { email: 'person@example.com' } },
    {
      path: '/api/account/reset-password/verify',
      body: { email: 'person@example.com', code: '01234567' },
    },
    {
      path: '/api/account/reset-password/verify',
      body: { email: 'person@example.com', code: '01234567' },
    },
    { path: '/api/account/reset-password/confirm', body: { password: 'password123' } },
  ]);
});

test('administration recovery advances and returns to a usable login form', async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/account/status') {
      return route.fulfill({
        json: { session: { authenticated: false }, supabase_configured: true },
      });
    }
    if (pathname === '/api/pairing') {
      return route.fulfill({ json: { url: 'https://localhost/#bridgeToken=test', addresses: [] } });
    }
    if (pathname === '/api/ports') {
      return route.fulfill({ json: { outputs: [], inputs: [], outputIndex: -1, inputIndex: -1 } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/');
  await page.setContent(
    require('node:fs').readFileSync(path.join(root, 'client/admin/index.html'), 'utf8'),
  );
  await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
  await page.addScriptTag({ path: path.join(root, 'client/admin/bridge.js') });
  await page.getByRole('button', { name: 'Esqueci minha senha' }).click();
  await page.locator('#account-login-email').fill('person@example.com');
  await page.getByRole('button', { name: 'Enviar código de recuperação' }).click();
  await expect(page.getByRole('button', { name: 'Validar código' })).toBeVisible();
  const codeInput = page.locator('#account-reset-verify-code');
  await expect(codeInput).toHaveAttribute('maxlength', '8');
  await codeInput.fill('12345');
  expect(await codeInput.evaluate((input) => input.checkValidity())).toBe(false);
  await codeInput.fill('12345678');
  await page.getByRole('button', { name: 'Validar código' }).click();
  await expect(page.getByRole('button', { name: 'Salvar nova senha' })).toBeVisible();
  await page.locator('#account-reset-new-password').fill('12345678');
  await page.locator('#account-reset-confirm-password').fill('12345678');
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(
    page.getByText('A senha deve ter pelo menos 8 caracteres, com letras e números.'),
  ).toBeVisible();
  await page.locator('#account-reset-new-password').fill('password123');
  await page.locator('#account-reset-confirm-password').fill('password123');
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(page.getByRole('button', { name: 'Entrar no FaderDeck' })).toBeVisible();
  await expect(page.locator('#account-login-email')).toBeEnabled();
  await expect(page.locator('#account-reset-verify-code')).toBeDisabled();
});
