'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const modulesPromise = Promise.all([
  import('../supabase/functions/_shared/infinitepay.mjs'),
  import('../supabase/functions/_shared/checkout-service.mjs'),
  import('../supabase/functions/_shared/infinitepay-webhook-handler.mjs'),
]);

function checkoutSupabaseFixture() {
  const inserted = [];
  const updates = [];
  const client = {
    from(table) {
      assert.equal(table, 'payment_orders');
      return {
        async insert(row) {
          inserted.push(row);
          return { error: null };
        },
        update(values) {
          const update = { values, filters: [] };
          updates.push(update);
          return {
            eq(column, value) {
              update.filters.push([column, value]);
              return this;
            },
            then(resolve, reject) {
              return Promise.resolve({ error: null }).then(resolve, reject);
            },
          };
        },
      };
    },
  };
  return { client, inserted, updates };
}

function webhookSupabaseFixture(order) {
  const calls = { rpc: [], reads: [] };
  const client = {
    from(table) {
      assert.equal(table, 'payment_orders');
      const query = { filters: [] };
      return {
        select(columns) {
          query.columns = columns;
          return this;
        },
        eq(column, value) {
          query.filters.push([column, value]);
          return this;
        },
        async maybeSingle() {
          calls.reads.push(query);
          return { data: order, error: null };
        },
      };
    },
    async rpc(name, args) {
      calls.rpc.push({ name, args });
      return { data: { paid: true, already_processed: false }, error: null };
    },
  };
  return { client, calls };
}

function webhookRequest(payload) {
  return new Request('https://functions.example.test/infinitepay-webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function responseJson(response) {
  return { status: response.status, body: await response.json() };
}

test('active licenses block duplicate purchases but permit Solo to Multi upgrade', async () => {
  const [, { assertCheckoutEligible }] = await modulesPromise;
  let licenses = [];
  const supabase = {
    from(table) {
      assert.equal(table, 'licenses');
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        then(resolve, reject) {
          return Promise.resolve({ data: licenses, error: null }).then(resolve, reject);
        },
      };
    },
  };
  const check = (planType) =>
    assertCheckoutEligible({ supabase, customerId: 'customer', planType, now: Date.now() });
  licenses = [{ plan_code: 'solo_30', valid_from: '2020-01-01', valid_until: null }];
  await assert.rejects(check('solo'), /Esta conta já possui a licença Solo ativa/);
  await check('multi');
  licenses.push({ plan_code: 'multi_50', valid_from: '2020-01-01', valid_until: null });
  await assert.rejects(check('solo'), /Esta conta já possui a licença Multi ativa/);
  await assert.rejects(check('multi'), /Esta conta já possui a licença Multi ativa/);
  licenses = [{ plan_code: 'multi_50', valid_from: '2020-01-01', valid_until: '2021-01-01' }];
  await check('solo');
});

test('fixed Solo/Multi prices and link payload are in centavos with single payment', async () => {
  const [infinitepay] = await modulesPromise;
  assert.equal(infinitepay.getPlan('solo').amountCents, 3000);
  assert.equal(infinitepay.getPlan('multi').amountCents, 5000);
  assert.equal(infinitepay.getPlan('multi').maxDevices, 2);
  const payload = infinitepay.buildCheckoutPayload({
    planType: 'multi',
    handle: 'faderdeck',
    orderNsu: 'FD-test-12345678',
    customerEmail: 'USER@example.com',
    webhookUrl: 'https://project.supabase.co/functions/v1/infinitepay-webhook',
    redirectUrl: 'https://fader-deck.vercel.app/?payment=complete',
    now: () => Date.parse('2026-01-01T10:00:00Z'),
  });
  assert.deepEqual(payload.items, [
    {
      quantity: 1,
      price: 5000,
      description: 'Licença FaderDeck Multi (até 2 dispositivos)',
    },
  ]);
  assert.deepEqual(payload.customer, { email: 'user@example.com' });
  assert.deepEqual(payload.webhook, {
    url: 'https://project.supabase.co/functions/v1/infinitepay-webhook',
    events: ['paid'],
  });
  assert.equal(payload.webhook_url, undefined);
  assert.deepEqual(payload.options, {
    single_payment: true,
    valid_until: '2026-01-01T11:00:00.000Z',
    payment_methods_enabled: ['credit_card', 'pix'],
  });
  assert.equal(
    infinitepay.extractCheckoutUrl({ link: 'https://checkout.infinitepay.io/pay/abc' }),
    'https://checkout.infinitepay.io/pay/abc',
  );
  assert.equal(infinitepay.extractCheckoutUrl({ link: 'https://attacker.example/pay/abc' }), null);
});

test('nested webhook identifiers are verified before fulfillment', async () => {
  const [, , webhookModule] = await modulesPromise;
  const fixture = webhookSupabaseFixture({
    order_nsu: 'FD-nested',
    user_id: 'user-1',
    plan_type: 'solo',
    amount_cents: 3000,
    status: 'pending',
    slug: null,
  });
  const handler = webhookModule.createInfinitePayWebhookHandler({
    createPrivilegedClient: () => fixture.client,
    getEnv: () => 'configured',
    fetchImpl: async () =>
      new Response(JSON.stringify({ success: true, paid: true, amount: 3000 })),
  });
  const response = await handler(
    webhookRequest({
      data: { order_nsu: 'FD-nested', transaction_nsu: 'txn', invoice_slug: 'abc' },
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(fixture.calls.rpc[0].args.p_order_nsu, 'FD-nested');
});

test('reconciliation checks the authenticated owner and verifies payment before fulfillment', async () => {
  const { reconcilePayment } = await import('../supabase/functions/_shared/reconcile-payment.mjs');
  const [, , webhookModule] = await modulesPromise;
  const order = {
    order_nsu: 'FD-reconcile',
    user_id: 'user-1',
    status: 'pending',
    amount_cents: 3000,
    transaction_nsu: null,
    slug: 'abc',
  };
  const filters = [];
  const rpc = [];
  const supabase = {
    from() {
      const current = [];
      return {
        select() {
          return this;
        },
        eq(column, value) {
          current.push([column, value]);
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        async maybeSingle() {
          filters.push(current);
          if (current.some(([key, value]) => key === 'user_id' && value !== order.user_id)) {
            return { data: null, error: null };
          }
          return { data: order, error: null };
        },
      };
    },
    async rpc(name, args) {
      rpc.push({ name, args });
      return { data: { already_processed: false }, error: null };
    },
  };
  let checks = 0;
  const webhookHandler = webhookModule.createInfinitePayWebhookHandler({
    createPrivilegedClient: () => supabase,
    getEnv: () => 'configured',
    fetchImpl: async () => {
      checks += 1;
      return new Response(JSON.stringify({ success: true, paid: true, amount: 3000 }));
    },
  });
  const body = { order_nsu: order.order_nsu, transaction_nsu: 'txn', slug: 'abc' };
  await assert.rejects(
    reconcilePayment({ supabase, user: { id: 'other-user' }, body, webhookHandler }),
    (error) => error.code === 'ORDER_NOT_FOUND',
  );
  assert.equal(checks, 0);
  const result = await reconcilePayment({ supabase, user: { id: 'user-1' }, body, webhookHandler });
  assert.deepEqual(result, { paid: true, order_nsu: 'FD-reconcile' });
  assert.ok(filters[0].some(([key, value]) => key === 'user_id' && value === 'other-user'));
  assert.equal(checks, 1);
  assert.equal(rpc[0].name, 'fulfill_infinitepay_payment');
  await assert.rejects(
    reconcilePayment({
      supabase,
      user: { id: 'user-1' },
      body: { order_nsu: order.order_nsu },
      webhookHandler,
    }),
    (error) => error.code === 'PAYMENT_DETAILS_REQUIRED',
  );
});

test('checkout creation inserts a pending order and saves a mocked InfinitePay link', async () => {
  const [, checkoutService] = await modulesPromise;
  const fixture = checkoutSupabaseFixture();
  let requestUrl;
  let requestOptions;
  const before = Date.now();
  const result = await checkoutService.createCheckoutOrder({
    supabase: fixture.client,
    user: { id: 'user-1' },
    customer: { email: 'customer@example.com' },
    planType: 'solo',
    handle: 'faderdeck',
    apiKey: 'test-only-key',
    webhookUrl: 'https://project.supabase.co/functions/v1/infinitepay-webhook',
    redirectUrl: 'https://fader-deck.vercel.app/?payment=complete',
    orderNsuFactory: () => 'FD-test-aaaaaaaa',
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return new Response(
        JSON.stringify({
          link: 'https://checkout.infinitepay.io/pay/abc',
          slug: 'abc',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
  });

  assert.equal(requestUrl, 'https://api.checkout.infinitepay.io/links');
  assert.equal(requestOptions.headers['X-Api-Key'], 'test-only-key');
  const requestBody = JSON.parse(requestOptions.body);
  assert.equal(requestBody.order_nsu, 'FD-test-aaaaaaaa');
  assert.equal(requestBody.items[0].price, 3000);
  assert.equal(requestBody.options.single_payment, true);
  assert.deepEqual(requestBody.options.payment_methods_enabled, ['credit_card', 'pix']);
  const expiration = Date.parse(requestBody.options.valid_until);
  assert.ok(expiration >= before + 60 * 60 * 1000);
  assert.ok(expiration <= Date.now() + 60 * 60 * 1000);
  assert.deepEqual(fixture.inserted, [
    {
      order_nsu: 'FD-test-aaaaaaaa',
      user_id: 'user-1',
      plan_type: 'solo',
      amount_cents: 3000,
      status: 'pending',
    },
  ]);
  assert.deepEqual(result, {
    checkout_url: 'https://checkout.infinitepay.io/pay/abc',
    order_nsu: 'FD-test-aaaaaaaa',
  });
  assert.deepEqual(fixture.updates[0].values, {
    checkout_url: 'https://checkout.infinitepay.io/pay/abc',
    slug: 'abc',
  });
});

test('payment_check requires success, paid, and the original amount; paid_amount may include fees', async () => {
  const [infinitepay] = await modulesPromise;
  assert.equal(
    infinitepay.isConfirmedPayment(
      { success: true, paid: true, amount: 5000, paid_amount: 5200 },
      5000,
    ),
    true,
  );
  assert.equal(
    infinitepay.isConfirmedPayment({ success: true, paid: false, amount: 5000 }, 5000),
    false,
  );
  assert.equal(
    infinitepay.isConfirmedPayment({ success: false, paid: true, amount: 5000 }, 5000),
    false,
  );
  assert.equal(
    infinitepay.isConfirmedPayment({ success: true, paid: true, amount: 4999 }, 5000),
    false,
  );
});

test('webhook confirms through payment_check and fulfills exactly once after a matching amount', async () => {
  const [, , webhookModule] = await modulesPromise;
  const fixture = webhookSupabaseFixture({
    order_nsu: 'FD-paid-12345678',
    user_id: 'user-1',
    plan_type: 'multi',
    amount_cents: 5000,
    status: 'pending',
    slug: 'invoice-abc',
  });
  let checkUrl;
  let checkBody;
  const handler = webhookModule.createInfinitePayWebhookHandler({
    createPrivilegedClient: () => fixture.client,
    getEnv: (key) =>
      ({ INFINITEPAY_HANDLE: 'faderdeck', INFINITEPAY_API_KEY: 'test-only-key' })[key],
    fetchImpl: async (url, options) => {
      checkUrl = url;
      checkBody = JSON.parse(options.body);
      return new Response(
        JSON.stringify({
          success: true,
          paid: true,
          amount: 5000,
          paid_amount: 5200,
          capture_method: 'credit_card',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
    logError() {},
  });

  const result = await responseJson(
    await handler(
      webhookRequest({
        order_nsu: 'FD-paid-12345678',
        transaction_nsu: 'txn-123',
        invoice_slug: 'invoice-abc',
        amount: 5000,
        paid_amount: 5200,
        receipt_url: 'https://receipt.example.test/123',
      }),
    ),
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.fulfilled, true);
  assert.equal(checkUrl, 'https://api.checkout.infinitepay.io/payment_check');
  assert.deepEqual(checkBody, {
    handle: 'faderdeck',
    order_nsu: 'FD-paid-12345678',
    transaction_nsu: 'txn-123',
    slug: 'invoice-abc',
  });
  assert.equal(fixture.calls.rpc.length, 1);
  assert.equal(fixture.calls.rpc[0].name, 'fulfill_infinitepay_payment');
  assert.equal(fixture.calls.rpc[0].args.p_amount_cents, 5000);
  assert.equal(fixture.calls.rpc[0].args.p_capture_method, 'credit_card');
});

test('a Pix payment is fulfilled only after server-side confirmation', async () => {
  const [, , webhookModule] = await modulesPromise;
  const fixture = webhookSupabaseFixture({
    order_nsu: 'FD-pix-test',
    user_id: 'user-1',
    plan_type: 'solo',
    amount_cents: 3000,
    status: 'pending',
    slug: 'invoice-pix',
  });
  let checks = 0;
  const handler = webhookModule.createInfinitePayWebhookHandler({
    createPrivilegedClient: () => fixture.client,
    getEnv: (key) =>
      ({ INFINITEPAY_HANDLE: 'faderdeck', INFINITEPAY_API_KEY: 'test-only-key' })[key],
    fetchImpl: async (url) => {
      assert.equal(url, 'https://api.checkout.infinitepay.io/payment_check');
      checks += 1;
      return new Response(
        JSON.stringify({ success: true, paid: true, amount: 3000, capture_method: 'pix' }),
        { status: 200 },
      );
    },
    logError() {},
  });
  const result = await responseJson(
    await handler(
      webhookRequest({
        order_nsu: 'FD-pix-test',
        transaction_nsu: 'txn-pix',
        slug: 'invoice-pix',
      }),
    ),
  );
  assert.equal(result.status, 200);
  assert.equal(checks, 1);
  assert.equal(fixture.calls.rpc.length, 1);
  assert.equal(fixture.calls.rpc[0].args.p_capture_method, 'pix');
  assert.equal(fixture.calls.rpc[0].args.p_amount_cents, 3000);
});

test('duplicate webhook is idempotent and does not call payment_check or create another license', async () => {
  const [, , webhookModule] = await modulesPromise;
  const fixture = webhookSupabaseFixture({
    order_nsu: 'FD-duplicate-12345678',
    user_id: 'user-1',
    plan_type: 'solo',
    amount_cents: 3000,
    status: 'paid',
    slug: 'invoice-duplicate',
  });
  let verificationCalls = 0;
  const handler = webhookModule.createInfinitePayWebhookHandler({
    createPrivilegedClient: () => fixture.client,
    getEnv: (key) =>
      ({ INFINITEPAY_HANDLE: 'faderdeck', INFINITEPAY_API_KEY: 'test-only-key' })[key],
    fetchImpl: async () => {
      verificationCalls += 1;
      throw new Error('The API must not be called for an already-paid order.');
    },
    logError() {},
  });
  const result = await responseJson(
    await handler(
      webhookRequest({
        order_nsu: 'FD-duplicate-12345678',
        transaction_nsu: 'txn-duplicate',
        slug: 'invoice-duplicate',
      }),
    ),
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.idempotent, true);
  assert.equal(verificationCalls, 0);
  assert.equal(fixture.calls.rpc.length, 0);
});

test('webhook blocks fulfillment if payment_check reports paid=false or a mismatched amount', async () => {
  const [, , webhookModule] = await modulesPromise;
  for (const paymentCheck of [
    { success: true, paid: false, amount: 5000 },
    { success: true, paid: true, amount: 4999 },
  ]) {
    const fixture = webhookSupabaseFixture({
      order_nsu: 'FD-unconfirmed-12345678',
      user_id: 'user-1',
      plan_type: 'multi',
      amount_cents: 5000,
      status: 'pending',
      slug: 'invoice-unconfirmed',
    });
    const handler = webhookModule.createInfinitePayWebhookHandler({
      createPrivilegedClient: () => fixture.client,
      getEnv: (key) =>
        ({ INFINITEPAY_HANDLE: 'faderdeck', INFINITEPAY_API_KEY: 'test-only-key' })[key],
      fetchImpl: async () => new Response(JSON.stringify(paymentCheck), { status: 200 }),
      logError() {},
    });
    const result = await responseJson(
      await handler(
        webhookRequest({
          order_nsu: 'FD-unconfirmed-12345678',
          transaction_nsu: 'txn-unconfirmed',
          slug: 'invoice-unconfirmed',
        }),
      ),
    );
    assert.equal(result.status, 409);
    assert.equal(fixture.calls.rpc.length, 0);
  }
});
