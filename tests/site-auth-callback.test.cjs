'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8');
const authCallback = fs.readFileSync(path.join(root, 'docs/auth-callback.js'), 'utf8');
const checkout = fs.readFileSync(path.join(root, 'docs/checkout.js'), 'utf8');
const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const viteConfig = fs.readFileSync(path.join(root, 'vite.config.mjs'), 'utf8');

test('credential forms do not fall back to GET without JavaScript', () => {
  for (const id of ['auth-confirmation-resend', 'checkout-auth-form', 'password-recovery-form']) {
    const form = html.match(new RegExp(`<form\\b[^>]*\\bid="${id}"[^>]*>`));
    assert.ok(form, `missing ${id}`);
    assert.match(form[0], /\bmethod="post"/i);
  }
});

test('website auth callback uses public Supabase configuration and handles both URL formats', () => {
  assert.equal(packageJson.dependencies['@supabase/supabase-js'] !== undefined, true);
  assert.match(envExample, /^VITE_SUPABASE_URL=$/m);
  assert.match(envExample, /^VITE_SUPABASE_PUBLISHABLE_KEY=$/m);
  assert.match(html, /type="module" src="\/auth-callback\.js"/);
  assert.match(authCallback, /window\.location\.search/);
  assert.match(authCallback, /window\.location\.hash/);
  assert.match(authCallback, /onAuthStateChange/);
  assert.match(authCallback, /PASSWORD_RECOVERY/);
  assert.match(authCallback, /history\.replaceState/);
  assert.match(authCallback, /export\s+\{\s*supabase\s*\}/);
});

test('website auth callback supports confirmation, recovery, password update and sign-out', () => {
  assert.match(authCallback, /callbackType === 'signup' \|\| callbackType === 'email'/);
  assert.match(authCallback, /callbackType === 'recovery'/);
  assert.match(authCallback, /auth\.updateUser\(\{\s+password:/);
  assert.match(authCallback, /auth\.signOut\(\)/);
  assert.match(authCallback, /Este link expirou ou é inválido\./);
  assert.match(html, /id="password-recovery-modal"/);
  assert.match(html, /minlength="8"/);
});

test('website portal offers authenticated InfinitePay checkout and reads only the signed-in account status', () => {
  assert.match(html, /data-checkout-plan="solo"/);
  assert.match(html, /data-checkout-plan="multi"/);
  assert.match(html, /Já paguei \/ Verificar agora/);
  assert.match(html, /type="module" src="\/checkout\.js"/);
  assert.match(checkout, /functions\.invoke\('create-checkout'/);
  assert.match(checkout, /Authorization:\s*`Bearer \$\{session\.access_token\}`/);
  assert.match(checkout, /'x-app-version': appVersion/);
  assert.match(checkout, /const appVersion = __FADERDECK_VERSION__/);
  assert.match(viteConfig, /__FADERDECK_VERSION__:\s*JSON\.stringify\(packageJson\.version\)/);
  assert.doesNotMatch(checkout, /from\('app_config'\)/);
  assert.match(checkout, /from\('payment_orders'\)/);
  assert.match(checkout, /from\('licenses'\)/);
  assert.match(checkout, /order_nsu/);
  assert.match(envExample, /^INFINITEPAY_API_KEY=$/m);
  assert.match(envExample, /^INFINITEPAY_HANDLE=$/m);
  assert.doesNotMatch(checkout, /inchk_[A-Za-z0-9_-]{10,}/);
});

function createCheckoutFixture({ session = null, orders = [], search = '' } = {}) {
  class Element {
    constructor() {
      this.hidden = false;
      this.disabled = false;
      this.dataset = {};
      this.value = '';
      this.textContent = '';
      this.listeners = {};
    }
    addEventListener(name, callback) {
      this.listeners[name] = callback;
    }
    focus() {}
    reset() {}
    getAttribute() {
      return null;
    }
    removeAttribute(name) {
      delete this[name];
    }
    click() {
      return this.fire('click');
    }
    async fire(name, event = {}) {
      await this.listeners[name](event);
    }
  }
  const selectors = [
    'checkout-account-status',
    'checkout-status-feedback',
    'checkout-auth-modal',
    'checkout-auth-form',
    'checkout-auth-email',
    'checkout-auth-password',
    'checkout-auth-name',
    'checkout-name-wrap',
    'checkout-auth-fields',
    'checkout-terms',
    'checkout-terms-wrap',
    'checkout-signed-in',
    'checkout-signed-in-email',
    'checkout-switch-account',
    'checkout-upgrade',
    'checkout-password-label',
    'checkout-password-note',
    'checkout-auth-message',
    'checkout-auth-submit',
    'checkout-auth-mode',
    'checkout-auth-description',
    'checkout-auth-title',
    'checkout-retry',
    'checkout-resend-confirmation',
    'checkout-auth-resend',
    'checkout-refresh-status',
    'checkout-account-open',
    'checkout-account-signout',
    'checkout-confirmed',
    'checkout-auth-close',
    'auth-feedback',
    'auth-feedback-message',
    'auth-confirmation-resend',
    'payment-confirmation-details',
    'payment-confirmation-instructions',
    'payment-new-downloads',
    'payment-redownload',
    'payment-session-warning',
    'payment-download-windows',
    'payment-download-mac',
    'download-windows',
    'download-mac',
  ];
  const elements = new Map(selectors.map((name) => [`#${name}`, new Element()]));
  const bar = new Element();
  elements.set('.checkout-portal-status', bar);
  const plans = ['solo', 'multi'].map((name) => {
    const plan = new Element();
    plan.dataset.checkoutPlan = name;
    return plan;
  });
  const planInputs = ['solo', 'multi'].map((name) => {
    const input = new Element();
    input.value = name;
    return input;
  });
  elements.get('#checkout-auth-modal').hidden = true;
  let currentSession = session;
  let currentUser = session?.user || null;
  let authListener;
  const state = {
    orders: orders.map((order) => ({ user_id: 'user', ...order })),
    licenses: [],
    calls: [],
    checkoutError: null,
    reconcileError: null,
    resendError: null,
    popups: [],
    popupBlocked: false,
    checkoutUrl: 'https://checkout.infinitepay.io/test/link',
    acceptances: [],
    acceptanceError: null,
    signOuts: [],
  };
  function query(table) {
    let rows = state[table === 'payment_orders' ? 'orders' : 'licenses'];
    const builder = {
      select: () => builder,
      order: () => builder,
      limit: () => builder,
      eq: (field, value) => {
        rows = rows.filter((row) =>
          field === 'customers.auth_user_id'
            ? row.customers?.auth_user_id === value
            : row[field] === value,
        );
        return builder;
      },
      neq: (field, value) => {
        rows = rows.filter((row) => row[field] !== value);
        return builder;
      },
      in: (field, values) => {
        rows = rows.filter((row) => values.includes(row[field]));
        return builder;
      },
      gte: (field, value) => {
        rows = rows.filter((row) => row[field] >= value);
        return builder;
      },
      not: (field) => {
        rows = rows.filter((row) => row[field] !== null && row[field] !== undefined);
        return builder;
      },
      then: (resolve, reject) => Promise.resolve({ data: rows, error: null }).then(resolve, reject),
    };
    return builder;
  }
  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: currentSession }, error: null }),
      getUser: async () => ({ data: { user: currentUser }, error: null }),
      updateUser: async (value) => {
        state.acceptances.push(value.data.legal_acceptance);
        return { error: state.acceptanceError };
      },
      signInWithPassword: async () => {
        currentUser = { id: 'user', email: 'buyer@example.com', email_confirmed_at: 'confirmed' };
        currentSession = { access_token: 'test', user: currentUser };
        return { error: null };
      },
      signOut: async (options) => {
        state.signOuts.push(options);
        currentSession = null;
        currentUser = null;
        return { error: null };
      },
      resend: async () => ({ error: state.resendError }),
      onAuthStateChange(callback) {
        authListener = callback;
      },
    },
    from: query,
    functions: {
      invoke: async (_name, options) => {
        state.calls.push(options.body);
        if (options.body.action === 'reconcile') {
          if (state.reconcileError) return { error: state.reconcileError };
          return { data: { paid: true }, error: null };
        }
        if (state.checkoutError) return { error: state.checkoutError };
        return {
          data: { checkout_url: state.checkoutUrl, order_nsu: 'order-1' },
          error: null,
        };
      },
    },
  };
  const document = {
    querySelector: (selector) => elements.get(selector),
    querySelectorAll: (selector) => (selector === '[data-checkout-plan]' ? plans : planInputs),
    body: { classList: { add() {}, remove() {} } },
  };
  const window = {
    location: {
      search,
      href: `https://faderdeck.com.br/${search}`,
      origin: 'https://faderdeck.com.br',
      reload() {},
    },
    history: {
      replaceState(_state, _title, url) {
        state.replacedUrl = url;
      },
    },
    requestAnimationFrame: (fn) => fn(),
    setTimeout: (fn, delay) => {
      if (!delay) queueMicrotask(fn);
      return 1;
    },
    clearTimeout() {},
    addEventListener() {},
    open() {
      if (state.popupBlocked) return null;
      const popup = {
        closed: false,
        location: { replace: (url) => (popup.url = url) },
        close: () => (popup.closed = true),
      };
      state.popups.push(popup);
      return popup;
    },
  };
  vm.runInNewContext(checkout.replace(/^import .*;\n/gm, ''), {
    document,
    window,
    supabase,
    trapDialogKeys() {},
    URL,
    URLSearchParams,
    __FADERDECK_VERSION__: '1.0.12',
  });
  return {
    elements,
    plans,
    state,
    async auth(user) {
      currentUser = user;
      currentSession = user ? { access_token: 'test', user } : null;
      authListener('SIGNED_IN', currentSession);
      await new Promise((resolve) => setImmediate(resolve));
    },
    setUser(user) {
      currentUser = user;
    },
  };
}

test('expired auth links in query or hash offer signup resend and close', async () => {
  for (const location of [
    { search: '?error=access_denied&error_code=otp_expired', hash: '' },
    { search: '', hash: '#error=access_denied&error_code=otp_expired' },
    { search: '', hash: '#error=access_denied&error_description=Email+link+is+expired' },
  ]) {
    class Element {
      constructor() {
        this.hidden = true;
        this.value = '';
        this.dataset = {};
        this.listeners = {};
      }
      addEventListener(name, callback) {
        this.listeners[name] = callback;
      }
      async fire(name) {
        await this.listeners[name]({ preventDefault() {} });
      }
    }
    const elements = new Map();
    const document = {
      title: 'FaderDeck',
      querySelector(selector) {
        if (!elements.has(selector)) elements.set(selector, new Element());
        return elements.get(selector);
      },
    };
    const calls = [];
    let resendError = null;
    const supabase = {
      auth: {
        onAuthStateChange() {},
        async resend(options) {
          calls.push(options);
          return { error: resendError };
        },
      },
    };
    const window = {
      location: { ...location, pathname: '/', origin: 'https://faderdeck.com.br' },
      history: { replaceState() {} },
    };
    vm.runInNewContext(
      authCallback
        .replace(/^import .*;\n/gm, '')
        .replaceAll('import.meta.env.VITE_SUPABASE_URL', "'https://example.supabase.co'")
        .replaceAll('import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY', "'public-key'")
        .replace(/export \{ supabase \};/, ''),
      { document, window, URLSearchParams, createClient: () => supabase },
    );
    const banner = elements.get('#auth-feedback-message');
    assert.match(banner.textContent, /Este link de confirmação ou acesso expirou/);
    assert.doesNotMatch(banner.textContent, /recuperação de senha/);
    assert.equal(elements.get('#auth-confirmation-resend').hidden, false);
    elements.get('#auth-confirmation-email').value = 'user@example.com';
    await elements.get('#auth-confirmation-resend').fire('submit');
    assert.equal(calls[0].type, 'signup');
    assert.equal(calls[0].email, 'user@example.com');
    assert.match(elements.get('#auth-confirmation-result').textContent, /novo link/);
    resendError = new Error('Rate limit');
    await elements.get('#auth-confirmation-resend').fire('submit');
    assert.match(
      elements.get('#auth-confirmation-result').textContent,
      /Não foi possível reenviar/,
    );
    assert.equal(elements.get('#auth-confirmation-submit').disabled, false);
    await elements.get('#auth-feedback-close').fire('click');
    assert.equal(elements.get('#auth-feedback').hidden, true);
  }
});

function visibleActions(elements) {
  return [
    'checkout-account-open',
    'checkout-account-signout',
    'checkout-resend-confirmation',
    'checkout-confirmed',
    'checkout-refresh-status',
    'checkout-retry',
  ].filter((name) => !elements.get(`#${name}`).hidden);
}

const confirmedUser = { id: 'user', email: 'buyer@example.com', email_confirmed_at: 'confirmed' };

test('password composition applies to signup and recovery but not existing-account login', async () => {
  const fixture = createCheckoutFixture();
  const password = fixture.elements.get('#checkout-auth-password');
  await fixture.plans[0].fire('click');
  const recoveryPattern = html.match(/id="new-password"[\s\S]*?pattern="([^"]+)"/)?.[1];
  assert.ok(recoveryPattern);
  assert.equal(password.pattern, recoveryPattern);
  const pattern = new RegExp(`^(?:${recoveryPattern})$`);
  for (const value of ['abc1234', 'abcdefgh', '12345678', '!!!!!123']) {
    assert.equal(pattern.test(value), false, value);
  }
  for (const value of ['abc12345', 'Abc123!@']) assert.equal(pattern.test(value), true, value);
  await fixture.elements.get('#checkout-auth-mode').fire('click');
  assert.equal(password.pattern, undefined);
  assert.equal(password.minLength, 0);
});

test('checkout bar displays logged-out, unconfirmed and ready states exclusively', async () => {
  const fixture = createCheckoutFixture();
  const { elements, plans } = fixture;
  assert.equal(elements.get('.checkout-portal-status').dataset.state, 'logged_out');
  assert.equal(elements.get('.checkout-portal-status').hidden, true);
  assert.deepEqual(visibleActions(elements), ['checkout-account-open']);
  await elements.get('#checkout-account-open').fire('click');
  assert.equal(elements.get('#checkout-auth-modal').hidden, false);
  await elements.get('#checkout-auth-close').fire('click');

  await fixture.auth({ ...confirmedUser, email_confirmed_at: null });
  assert.equal(elements.get('.checkout-portal-status').dataset.state, 'unconfirmed_email');
  assert.equal(elements.get('.checkout-portal-status').hidden, false);
  assert.match(elements.get('#checkout-account-status').textContent, /buyer@example.com/);
  assert.deepEqual(visibleActions(elements), [
    'checkout-resend-confirmation',
    'checkout-confirmed',
  ]);
  assert.ok(plans.every((button) => button.disabled));
  await elements.get('#checkout-resend-confirmation').fire('click');
  assert.match(elements.get('#checkout-status-feedback').textContent, /Enviamos/);
  assert.equal(elements.get('#checkout-resend-confirmation').disabled, true);
  fixture.setUser(confirmedUser);
  await elements.get('#checkout-confirmed').fire('click');
  assert.equal(elements.get('.checkout-portal-status').dataset.state, 'ready');
  assert.equal(elements.get('.checkout-portal-status').hidden, false);
  assert.equal(
    elements.get('#checkout-account-status').textContent,
    'Conectado como buyer@example.com',
  );
  assert.deepEqual(visibleActions(elements), ['checkout-account-signout']);
  assert.ok(plans.every((button) => !button.disabled));
  await elements.get('#checkout-account-signout').fire('click');
  assert.equal(elements.get('.checkout-portal-status').dataset.state, 'logged_out');
  assert.equal(elements.get('.checkout-portal-status').hidden, true);
});

test('a checkout opens a separate tab and a recent pending order survives reload', async () => {
  const fixture = createCheckoutFixture();
  await fixture.auth(confirmedUser);
  await fixture.plans[0].fire('click');
  await fixture.elements.get('#checkout-auth-form').fire('submit', { preventDefault() {} });
  assert.equal(fixture.state.popups[0].url, 'https://checkout.infinitepay.io/test/link');
  assert.equal(fixture.elements.get('.checkout-portal-status').dataset.state, 'pending_payment');
  assert.deepEqual(visibleActions(fixture.elements), ['checkout-refresh-status']);
  assert.equal(fixture.state.calls[0].plan_type, 'solo');

  const recent = {
    order_nsu: 'pending',
    status: 'pending',
    created_at: new Date().toISOString(),
    checkout_url: 'https://checkout.infinitepay.io/test',
  };
  const restored = createCheckoutFixture({ orders: [recent] });
  await restored.auth(confirmedUser);
  assert.equal(restored.elements.get('.checkout-portal-status').dataset.state, 'pending_payment');
  const expired = createCheckoutFixture({
    orders: [{ ...recent, created_at: new Date(Date.now() - 61 * 60 * 1000).toISOString() }],
  });
  await expired.auth(confirmedUser);
  assert.equal(expired.elements.get('.checkout-portal-status').dataset.state, 'ready');
});

test('checkout errors after login remain visible with a retry action', async () => {
  const fixture = createCheckoutFixture();
  const { elements, state, plans } = fixture;
  state.checkoutError = {
    context: new Response(JSON.stringify({ message: 'Falha ao criar checkout.' }), { status: 503 }),
  };
  await plans[0].fire('click');
  await elements.get('#checkout-auth-mode').fire('click');
  elements.get('#checkout-auth-email').value = 'buyer@example.com';
  elements.get('#checkout-auth-password').value = 'password';
  await elements.get('#checkout-auth-form').fire('submit', { preventDefault() {} });
  assert.equal(elements.get('#checkout-auth-modal').hidden, false);
  assert.equal(elements.get('.checkout-portal-status').dataset.state, 'error');
  assert.equal(elements.get('#checkout-account-status').textContent, 'Falha ao criar checkout.');
  assert.deepEqual(visibleActions(elements), ['checkout-retry']);
  await fixture.auth(confirmedUser);
  assert.equal(elements.get('#checkout-account-status').textContent, 'Falha ao criar checkout.');
  assert.deepEqual(visibleActions(elements), ['checkout-retry']);
  state.checkoutError = null;
  await elements.get('#checkout-retry').fire('click');
  await elements.get('#checkout-auth-form').fire('submit', { preventDefault() {} });
  assert.equal(elements.get('.checkout-portal-status').dataset.state, 'pending_payment');
});

test('checkout refuses blocked popups and untrusted provider URLs', async () => {
  const fixture = createCheckoutFixture();
  await fixture.auth(confirmedUser);
  fixture.state.popupBlocked = true;
  await fixture.plans[0].fire('click');
  await fixture.elements.get('#checkout-auth-form').fire('submit', { preventDefault() {} });
  assert.match(fixture.elements.get('#checkout-account-status').textContent, /Permita pop-ups/);
  assert.equal(fixture.state.calls.length, 0);
  fixture.state.popupBlocked = false;
  fixture.state.checkoutUrl = 'https://infinitepay.io.evil.example/link';
  await fixture.elements.get('#checkout-retry').fire('click');
  await fixture.elements.get('#checkout-auth-form').fire('submit', { preventDefault() {} });
  assert.match(
    fixture.elements.get('#checkout-account-status').textContent,
    /link de pagamento válido/,
  );
  assert.equal(fixture.state.popups[0].closed, true);
});

test('payment verification retries the reconciliation with return identifiers', async () => {
  const recent = {
    order_nsu: 'order-1',
    plan_type: 'solo',
    status: 'pending',
    created_at: new Date().toISOString(),
    checkout_url: 'https://checkout.infinitepay.io/test',
  };
  const fixture = createCheckoutFixture({
    orders: [recent],
    search: '?payment=complete&order_nsu=order-1&transaction_nsu=txn&slug=slug',
  });
  fixture.state.reconcileError = { message: 'Falha na verificação' };
  await fixture.auth(confirmedUser);
  assert.equal(fixture.elements.get('.checkout-portal-status').dataset.state, 'error');
  assert.deepEqual(visibleActions(fixture.elements), ['checkout-retry']);
  fixture.state.reconcileError = null;
  fixture.state.licenses = [
    {
      status: 'active',
      plan_code: 'solo_30',
      max_devices: 1,
      valid_from: '2020-01-01',
      valid_until: null,
      customers: { auth_user_id: 'user' },
    },
  ];
  await fixture.elements.get('#checkout-retry').fire('click');
  assert.equal(fixture.elements.get('.checkout-portal-status').dataset.state, 'logged_out');
  assert.deepEqual({ ...fixture.state.signOuts[0] }, { scope: 'local' });
  assert.deepEqual(
    { ...fixture.state.calls.at(-1) },
    {
      action: 'reconcile',
      order_nsu: 'order-1',
      transaction_nsu: 'txn',
      slug: 'slug',
    },
  );
  assert.equal(fixture.elements.get('#auth-feedback').hidden, false);
  assert.equal(fixture.state.replacedUrl, 'https://faderdeck.com.br/');
});
