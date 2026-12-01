'use strict';

/* global document, window */
const { test, expect } = require('@playwright/test');

async function mockSupabase(page) {
  await page.addInitScript(() => {
    let session = null;
    let user = null;
    let listener;
    const state = { orders: [], licenses: [], failCheckout: false };
    const supabase = {
      auth: {
        onAuthStateChange(callback) {
          listener = callback;
          queueMicrotask(() => callback('INITIAL_SESSION', session));
        },
        getSession: async () => ({ data: { session }, error: null }),
        getUser: async () => ({ data: { user }, error: null }),
        resend: async () => ({ error: null }),
        signOut: async () => {
          session = null;
          user = null;
          listener('SIGNED_OUT', null);
          return { error: null };
        },
      },
      from(table) {
        let rows = state[table === 'payment_orders' ? 'orders' : 'licenses'];
        const query = {
          select: () => query,
          order: () => query,
          limit: () => query,
          eq: (field, value) => {
            rows = rows.filter((row) => row[field] === value);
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
            Promise.resolve({ data: rows, error: null }).then(resolve, reject),
        };
        return query;
      },
      functions: {
        invoke: async (_name, options) => {
          if (options.body.action === 'reconcile') return { data: { paid: true }, error: null };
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
  await expect(bar).toHaveAttribute('data-state', 'error');
  await expect(bar).toContainText('Falha ao criar checkout.');
  await expect(actions).toHaveCount(1);
  await expect(bar.getByRole('button', { name: 'Tentar novamente' })).toBeVisible();

  await page.evaluate(() => (window.__checkoutTest.state.failCheckout = false));
  const popupPromise = page.waitForEvent('popup');
  await bar.getByRole('button', { name: 'Tentar novamente' }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL('https://checkout.infinitepay.io/test/link');
  await expect(bar).toHaveAttribute('data-state', 'pending_payment');
  await expect(actions).toHaveCount(1);
  await expect(bar.getByRole('button', { name: 'Já paguei / Verificar agora' })).toBeVisible();
  await popup.close();
});

test('contextual actions remain readable on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockSupabase(page);
  await page.goto('/#planos');
  const bar = page.locator('.checkout-portal-status');
  await expect(bar).toHaveAttribute('data-state', 'logged_out');
  await expect(bar.getByRole('button', { name: 'Entrar ou criar conta' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
