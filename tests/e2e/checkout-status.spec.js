'use strict';

/* global document, window */
const { test, expect } = require('@playwright/test');

async function mockSupabase(page) {
  await page.addInitScript(() => {
    let session = null;
    let user = null;
    let listener;
    const state = {
      orders: [],
      licenses: [],
      trials: [],
      failCheckout: false,
      duplicateEmail: false,
      acceptanceError: false,
      acceptances: [],
      signups: [],
      calls: [],
      signOuts: [],
      signOutError: false,
      failTrials: false,
    };
    const supabase = {
      auth: {
        onAuthStateChange(callback) {
          listener = callback;
          queueMicrotask(() => callback('INITIAL_SESSION', session));
        },
        getSession: async () => ({ data: { session }, error: null }),
        getUser: async () => ({ data: { user }, error: null }),
        signUp: async (options) => {
          state.signups.push(options);
          return state.duplicateEmail
            ? {
                data: {},
                error: { code: 'user_already_exists', message: 'User already registered' },
              }
            : { data: { session: null, user: { id: 'user', identities: [{}] } }, error: null };
        },
        updateUser: async ({ data }) => {
          state.acceptances.push(data.legal_acceptance);
          return { error: state.acceptanceError ? { message: 'Falha ao salvar' } : null };
        },
        resend: async () => ({ error: null }),
        signOut: async (options) => {
          state.signOuts.push(options);
          if (state.signOutError) return { error: { message: 'Falha ao sair' } };
          session = null;
          user = null;
          listener('SIGNED_OUT', null);
          return { error: null };
        },
      },
      from(table) {
        let rows = state[table === 'payment_orders' ? 'orders' : table];
        const query = {
          select: () => query,
          order: () => query,
          limit: () => query,
          eq: (field, value) => {
            rows = rows.filter((row) =>
              field === 'customers.auth_user_id'
                ? row.customers?.auth_user_id === value
                : row[field] === value,
            );
            return query;
          },
          neq: (field, value) => {
            rows = rows.filter((row) => row[field] !== value);
            return query;
          },
          in: (field, values) => {
            rows = rows.filter((row) => values.includes(row[field]));
            return query;
          },
          gte: (field, value) => {
            rows = rows.filter((row) => row[field] >= value);
            return query;
          },
          not: (field) => {
            rows = rows.filter((row) => row[field] != null);
            return query;
          },
          then: (resolve, reject) =>
            Promise.resolve({
              data: rows,
              error:
                table === 'trials' && state.failTrials ? { message: 'Falha no histórico' } : null,
            }).then(resolve, reject),
        };
        return query;
      },
      functions: {
        invoke: async (_name, options) => {
          if (options.body.action === 'reconcile') return { data: { paid: true }, error: null };
          state.calls.push(options.body);
          if (state.failCheckout) return { error: { message: 'Falha ao criar checkout.' } };
          return {
            data: {
              order_nsu: 'order-1',
              checkout_url: 'https://checkout.infinitepay.io/test/link',
            },
            error: null,
          };
        },
      },
    };
    window.__checkoutTest = {
      supabase,
      state,
      signIn(nextUser) {
        user = nextUser;
        session = { access_token: 'test', user };
        listener('SIGNED_IN', session);
      },
      confirmEmail() {
        user = { ...user, email_confirmed_at: 'confirmed' };
      },
    };
  });
  await page.route('**/auth-callback.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: 'export const supabase = window.__checkoutTest.supabase;',
    }),
  );
}

test('checkout bar switches between the five user states and retains actionable errors', async ({
  page,
  context,
}) => {
  await mockSupabase(page);
  await context.route('https://checkout.infinitepay.io/**', (route) =>
    route.fulfill({ status: 200, body: 'Checkout de teste' }),
  );
  await page.goto('/#planos');
  const bar = page.locator('.checkout-portal-status');
  const actions = bar.locator('.checkout-status-action:visible');
  await expect(bar).toHaveAttribute('data-state', 'logged_out');
  await expect(actions).toHaveCount(1);
  await expect(bar.getByRole('button', { name: 'Entrar ou criar conta' })).toBeVisible();
  await page.evaluate(() =>
    window.__checkoutTest.signIn({
      id: 'user',
      email: 'buyer@example.com',
      email_confirmed_at: null,
    }),
  );
  await expect(bar).toHaveAttribute('data-state', 'unconfirmed_email');
  await expect(actions).toHaveCount(2);
  await expect(bar).toContainText('buyer@example.com');
  await expect(page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' })).toBeDisabled();
  await bar.getByRole('button', { name: 'Reenviar e-mail' }).click();
  await expect(bar).toContainText('Enviamos um novo link');
  await expect(bar.getByRole('button', { name: /Reenviar em/ })).toBeDisabled();
  await page.evaluate(() => window.__checkoutTest.confirmEmail());
  await bar.getByRole('button', { name: 'Já confirmei' }).click();
  await expect(bar).toHaveAttribute('data-state', 'ready');
  await expect(actions).toHaveCount(1);
  await expect(bar).toContainText('Conectado como buyer@example.com');

  await page.evaluate(() => (window.__checkoutTest.state.failCheckout = true));
  await page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' }).click();
  await page.getByLabel(/Li e aceito/).check();
  await page.getByRole('button', { name: 'Continuar para pagamento' }).click();
  await expect(bar).toHaveAttribute('data-state', 'error');
  await expect(bar).toContainText('Falha ao criar checkout.');
  await expect(actions).toHaveCount(1);
  await expect(bar.getByRole('button', { name: 'Tentar novamente' })).toBeVisible();

  await page.evaluate(() => (window.__checkoutTest.state.failCheckout = false));
  await page.getByRole('button', { name: 'Fechar', exact: true }).click();
  await bar.getByRole('button', { name: 'Tentar novamente' }).click();
  await page.getByLabel(/Li e aceito/).check();
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Continuar para pagamento' }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL('https://checkout.infinitepay.io/test/link');
  await expect(bar).toHaveAttribute('data-state', 'pending_payment');
  await expect(actions).toHaveCount(1);
  await expect(bar.getByRole('button', { name: 'Já paguei / Verificar agora' })).toBeVisible();
  await popup.close();
});

test('checkout blocks owned plans and allows Solo to Multi upgrade', async ({ page, context }) => {
  await mockSupabase(page);
  await context.route('https://checkout.infinitepay.io/**', (route) =>
    route.fulfill({ status: 200, body: 'Checkout de teste' }),
  );
  await page.goto('/#planos');
  await page.evaluate(() => {
    window.__checkoutTest.state.licenses = [
      {
        plan_code: 'solo_30',
        status: 'active',
        valid_from: '2020-01-01',
        valid_until: null,
        customers: { auth_user_id: 'user' },
      },
    ];
    window.__checkoutTest.signIn({
      id: 'user',
      email: 'buyer@example.com',
      email_confirmed_at: 'yes',
    });
  });
  await page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' }).click();
  const modal = page.getByRole('dialog', { name: /Escolha seu plano/ });
  await expect(modal).toContainText('Esta conta já possui a licença Solo ativa.');
  await expect(modal.getByRole('button', { name: 'Continuar para pagamento' })).toBeDisabled();
  await modal.getByLabel(/Plano Multi/).check();
  await expect(modal.getByText('Upgrade disponível')).toBeVisible();
  await modal.getByLabel(/Li e aceito/).check();
  const popupPromise = page.waitForEvent('popup');
  await modal.getByRole('button', { name: 'Continuar para pagamento' }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL('https://checkout.infinitepay.io/test/link');
  expect(await page.evaluate(() => window.__checkoutTest.state.calls.at(-1).plan_type)).toBe(
    'multi',
  );
  await popup.close();
  await page.evaluate(() => {
    window.__checkoutTest.state.licenses[0].plan_code = 'multi_50';
  });
  await page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' }).click();
  await expect(modal).toContainText('Esta conta já possui a licença Multi ativa.');
  await modal.getByLabel(/Plano Multi/).check();
  await expect(modal).toContainText('Esta conta já possui a licença Multi ativa.');
  await expect(modal.getByRole('button', { name: 'Continuar para pagamento' })).toBeDisabled();
});

test('duplicate signup switches to login while preserving the selected plan', async ({ page }) => {
  await mockSupabase(page);
  await page.goto('/#planos');
  await page.evaluate(() => (window.__checkoutTest.state.duplicateEmail = true));
  await page.getByRole('button', { name: 'Assinar Plano Multi (R$ 50)' }).click();
  const modal = page.getByRole('dialog', { name: /Escolha seu plano/ });
  await expect(modal.getByLabel(/Plano Multi/)).toBeChecked();
  await modal.getByLabel('Nome completo').fill('Pessoa de teste');
  await modal.getByLabel('E-mail').fill('buyer@example.com');
  await modal.getByLabel('Crie uma senha').fill('test-password');
  await modal.getByLabel(/Li e aceito/).check();
  await modal.getByRole('button', { name: 'Continuar para pagamento' }).click();
  await expect(modal).toContainText(
    'Este e-mail já possui uma conta cadastrada. Faça login para continuar ou fazer upgrade.',
  );
  await expect(modal.getByLabel('Senha', { exact: true })).toBeVisible();
  await expect(modal.getByLabel(/Plano Multi/)).toBeChecked();
});

test('signup records versioned acceptance even when email confirmation is required', async ({
  page,
}) => {
  await mockSupabase(page);
  await page.goto('/#planos');
  await page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' }).click();
  const modal = page.getByRole('dialog', { name: /Escolha seu plano/ });
  await modal.getByLabel('Nome completo').fill('Pessoa de teste');
  await modal.getByLabel('E-mail').fill('buyer@example.com');
  await modal.getByLabel('Crie uma senha').fill('test-password');
  await modal.getByLabel(/Li e aceito/).check();
  await modal.getByRole('button', { name: 'Continuar para pagamento' }).click();
  await expect(modal).toContainText('Conta criada. Confirme seu e-mail');
  const acceptance = await page.evaluate(
    () => window.__checkoutTest.state.signups[0].options.data.legal_acceptance,
  );
  expect(acceptance.version).toBe('2026-12-01');
  expect(Number.isFinite(Date.parse(acceptance.accepted_at))).toBe(true);
});

test('new checkout signup sees downloads after confirmed payment and local sign-out', async ({
  page,
  context,
}) => {
  await mockSupabase(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await context.route('https://checkout.infinitepay.io/**', (route) =>
    route.fulfill({ status: 200, body: 'Checkout de teste' }),
  );
  await page.goto('/#planos');
  await page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' }).click();
  const modal = page.getByRole('dialog', { name: /Escolha seu plano/ });
  await modal.getByLabel('Nome completo').fill('Pessoa de teste');
  await modal.getByLabel('E-mail').fill('buyer@example.com');
  await modal.getByLabel('Crie uma senha').fill('test-password');
  await modal.getByLabel(/Li e aceito/).check();
  await modal.getByRole('button', { name: 'Continuar para pagamento' }).click();
  await expect(modal).toContainText('Conta criada. Confirme seu e-mail');
  await page.evaluate(() => {
    const metadata = window.__checkoutTest.state.signups[0].options.data;
    window.__checkoutTest.signIn({
      id: 'user',
      email: 'buyer@example.com',
      email_confirmed_at: 'yes',
      user_metadata: metadata,
    });
  });
  await modal.getByLabel(/Li e aceito/).check();
  const popupPromise = page.waitForEvent('popup');
  await modal.getByRole('button', { name: 'Continuar para pagamento' }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL('https://checkout.infinitepay.io/test/link');
  await popup.close();
  await page.evaluate(() => {
    window.__checkoutTest.state.orders = [
      {
        order_nsu: 'order-1',
        user_id: 'user',
        plan_type: 'solo',
        status: 'paid',
        created_at: new Date(Date.now() - 60_000).toISOString(),
      },
    ];
    window.__checkoutTest.state.licenses = [
      {
        plan_code: 'solo_30',
        status: 'active',
        valid_from: '2020-01-01',
        valid_until: null,
        created_at: new Date().toISOString(),
        customers: { auth_user_id: 'user' },
      },
    ];
  });
  await page.getByRole('button', { name: 'Já paguei / Verificar agora' }).click();
  const feedback = page.locator('#auth-feedback');
  await expect(feedback).toContainText('Pagamento confirmado. Sua licença Solo está ativa.');
  await expect(feedback).toContainText('Baixe o FaderDeck, abra o programa');
  await expect(feedback.getByRole('link', { name: 'Baixar para Windows' })).toHaveAttribute(
    'href',
    /FaderDeck-Windows-Setup\.exe$/,
  );
  await expect(feedback.getByRole('link', { name: 'Baixar para macOS' })).toHaveAttribute(
    'href',
    /FaderDeck-Mac\.dmg$/,
  );
  await expect(feedback.getByRole('link', { name: 'Baixar para macOS' })).toBeInViewport();
  await expect(feedback.getByRole('link', { name: 'Baixar instalador novamente' })).toBeHidden();
  expect(await page.evaluate(() => window.__checkoutTest.state.signOuts)).toEqual([
    { scope: 'local' },
  ]);
  await expect(page.locator('.checkout-portal-status')).toHaveAttribute('data-state', 'logged_out');
});

for (const history of ['trial', 'upgrade', 'unavailable']) {
  test(`existing ${history} account returns to installed app after payment`, async ({
    page,
    context,
  }) => {
    await mockSupabase(page);
    await context.route('https://checkout.infinitepay.io/**', (route) =>
      route.fulfill({ status: 200, body: 'Checkout de teste' }),
    );
    await page.goto('/#planos');
    await page.evaluate((kind) => {
      const state = window.__checkoutTest.state;
      if (kind === 'trial') state.trials = [{ id: 'trial', customers: { auth_user_id: 'user' } }];
      if (kind === 'unavailable') state.failTrials = true;
      if (kind === 'upgrade') {
        state.licenses = [
          {
            plan_code: 'solo_30',
            status: 'active',
            valid_from: '2020-01-01',
            valid_until: null,
            customers: { auth_user_id: 'user' },
          },
        ];
        state.orders = [{ order_nsu: 'previous', user_id: 'user', status: 'paid' }];
      }
      window.__checkoutTest.signIn({
        id: 'user',
        email: 'buyer@example.com',
        email_confirmed_at: 'yes',
        user_metadata: { checkout_signup: true },
      });
    }, history);
    await page.getByRole('button', { name: 'Assinar Plano Multi (R$ 50)' }).click();
    const modal = page.getByRole('dialog', { name: /Escolha seu plano/ });
    await modal.getByLabel(/Li e aceito/).check();
    const popupPromise = page.waitForEvent('popup');
    await modal.getByRole('button', { name: 'Continuar para pagamento' }).click();
    const popup = await popupPromise;
    await expect(popup).toHaveURL('https://checkout.infinitepay.io/test/link');
    await popup.close();
    await page.evaluate(() => {
      window.__checkoutTest.state.orders.push({
        order_nsu: 'order-1',
        user_id: 'user',
        plan_type: 'multi',
        status: 'paid',
        created_at: new Date(Date.now() - 60_000).toISOString(),
      });
      window.__checkoutTest.state.licenses = [
        {
          plan_code: 'multi_50',
          status: 'active',
          valid_from: '2020-01-01',
          valid_until: null,
          created_at: new Date().toISOString(),
          customers: { auth_user_id: 'user' },
        },
      ];
    });
    await page.getByRole('button', { name: 'Já paguei / Verificar agora' }).click();
    const feedback = page.locator('#auth-feedback');
    await expect(feedback).toContainText('Pagamento confirmado. Sua licença Multi está ativa.');
    if (history === 'unavailable') {
      await expect(feedback).toContainText('Não foi possível identificar o histórico da conta.');
    } else {
      await expect(feedback).toContainText(
        'Sua licença já está vinculada à conta buyer@example.com.',
      );
      await expect(feedback).toContainText('Atualizar licença');
    }
    await expect(feedback.getByRole('link', { name: 'Baixar instalador novamente' })).toBeVisible();
    await expect(feedback.getByRole('link', { name: 'Baixar para Windows' })).toBeHidden();
    expect(await page.evaluate(() => window.__checkoutTest.state.signOuts)).toEqual([
      { scope: 'local' },
    ]);
  });
}

test('confirmation waits for the purchased license and reports sign-out failure', async ({
  page,
  context,
}) => {
  await mockSupabase(page);
  await context.route('https://checkout.infinitepay.io/**', (route) =>
    route.fulfill({ status: 200, body: 'Checkout de teste' }),
  );
  await page.goto('/#planos');
  await page.evaluate(() => {
    window.__checkoutTest.signIn({
      id: 'user',
      email: 'buyer@example.com',
      email_confirmed_at: 'yes',
    });
  });
  await page.getByRole('button', { name: 'Assinar Plano Multi (R$ 50)' }).click();
  await page.getByLabel(/Li e aceito/).check();
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Continuar para pagamento' }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL('https://checkout.infinitepay.io/test/link');
  await popup.close();
  await page.evaluate(() => {
    const state = window.__checkoutTest.state;
    state.signOutError = true;
    state.orders = [{ order_nsu: 'order-1', user_id: 'user', plan_type: 'multi', status: 'paid' }];
    state.licenses = [
      {
        plan_code: 'solo_30',
        status: 'active',
        valid_from: '2020-01-01',
        valid_until: '2021-01-01',
        customers: { auth_user_id: 'user' },
      },
    ];
  });
  await page.getByRole('button', { name: 'Já paguei / Verificar agora' }).click();
  await expect(page.locator('.checkout-portal-status')).toContainText(
    'Pagamento confirmado, mas a licença ainda não está disponível',
  );
  expect(await page.evaluate(() => window.__checkoutTest.state.signOuts)).toEqual([]);
  await page.evaluate(() => {
    window.__checkoutTest.state.licenses[0].valid_until = null;
  });
  await page.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(page.locator('.checkout-portal-status')).toContainText(
    'Pagamento confirmado, mas a licença do plano ainda não está disponível',
  );
  expect(await page.evaluate(() => window.__checkoutTest.state.signOuts)).toEqual([]);
  await page.evaluate(() => {
    window.__checkoutTest.state.licenses[0].plan_code = 'multi_50';
  });
  await page.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(page.locator('#auth-feedback')).toContainText(
    'Não foi possível encerrar a sessão web',
  );
  await expect(page.locator('.checkout-portal-status')).toHaveAttribute('data-state', 'error');
  await page.evaluate(() => (window.__checkoutTest.state.signOutError = false));
  await page.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(page.locator('.checkout-portal-status')).toHaveAttribute('data-state', 'logged_out');
  await expect(page.locator('#payment-session-warning')).toBeHidden();
});

test('checkout requires acceptance and stops if recording it fails', async ({ page }) => {
  await mockSupabase(page);
  await page.goto('/#planos');
  await page.evaluate(() => {
    window.__checkoutTest.signIn({
      id: 'user',
      email: 'buyer@example.com',
      email_confirmed_at: 'yes',
    });
    window.__checkoutTest.state.acceptanceError = true;
  });
  await page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' }).click();
  const modal = page.getByRole('dialog', { name: /Escolha seu plano/ });
  await modal.getByRole('button', { name: 'Continuar para pagamento' }).click();
  expect(await page.evaluate(() => window.__checkoutTest.state.calls.length)).toBe(0);
  await modal.getByLabel(/Li e aceito/).check();
  await modal.getByRole('button', { name: 'Continuar para pagamento' }).click();
  await expect(modal).toContainText('Não foi possível registrar o aceite');
  expect(await page.evaluate(() => window.__checkoutTest.state.calls.length)).toBe(0);
});

test('checkout traps keyboard focus and Escape returns focus to opener', async ({ page }) => {
  await mockSupabase(page);
  await page.goto('/#planos');
  const opener = page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' });
  await opener.click();
  const modal = page.getByRole('dialog', { name: /Escolha seu plano/ });
  const close = modal.getByRole('button', { name: 'Fechar', exact: true });
  await close.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(modal.getByRole('button', { name: /Já comprou/ })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(opener).toBeFocused();
});

test('checkout labels and disabled button meet 4.5 contrast on their solid backgrounds', async ({
  page,
}) => {
  await mockSupabase(page);
  await page.goto('/#planos');
  await page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' }).click();
  const modal = page.getByRole('dialog', { name: /Escolha seu plano/ });
  const contrast = async (selector, backgroundSelector) =>
    modal.locator(selector).evaluate((element, bgSelector) => {
      const read = (color) => color.match(/\d+/g).slice(0, 3).map(Number);
      const luminance = (color) => {
        const [r, g, b] = color.map((v) => {
          v /= 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const text = luminance(read(window.getComputedStyle(element).color));
      const background = luminance(
        read(window.getComputedStyle(element.closest(bgSelector)).backgroundColor),
      );
      return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
    }, backgroundSelector);
  expect(
    await contrast('label[for="checkout-auth-email"]', '.checkout-card'),
  ).toBeGreaterThanOrEqual(4.5);
  await modal.getByRole('button', { name: 'Continuar para pagamento' }).evaluate((element) => {
    element.disabled = true;
  });
  await expect
    .poll(() => contrast('#checkout-auth-submit', '#checkout-auth-submit'))
    .toBeGreaterThanOrEqual(4.5);
});

test('contextual actions remain readable on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockSupabase(page);
  await page.goto('/#planos');
  const bar = page.locator('.checkout-portal-status');
  await expect(bar).toHaveAttribute('data-state', 'logged_out');
  await expect(bar.getByRole('button', { name: 'Entrar ou criar conta' })).toBeVisible();
  await page.getByRole('button', { name: 'Assinar Plano Solo (R$ 30)' }).click();
  const modal = page.getByRole('dialog', { name: /Escolha seu plano/ });
  await expect(modal.getByLabel('Nome completo')).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Continuar para pagamento' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
