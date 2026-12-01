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
  assert.match(html, /Já paguei \/ Atualizar status/);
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

test('checkout errors after login remain visible with a retry action', async () => {
  class Element {
    constructor() {
      this.hidden = false;
      this.disabled = false;
      this.dataset = {};
      this.value = '';
      this.listeners = {};
    }
    addEventListener(name, callback) {
      this.listeners[name] = callback;
    }
    focus() {}
    reset() {}
    async fire(name, event = {}) {
      await this.listeners[name](event);
    }
  }
  const selectors = [
    'checkout-account-status',
    'checkout-auth-modal',
    'checkout-auth-form',
    'checkout-auth-email',
    'checkout-auth-password',
    'checkout-auth-confirm',
    'checkout-auth-confirm-wrap',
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
    'checkout-auth-close',
  ];
  const elements = new Map(selectors.map((name) => [`#${name}`, new Element()]));
  const plan = new Element();
  plan.dataset.checkoutPlan = 'solo';
  let session = null;
  const supabase = {
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
      signInWithPassword: async () => {
        session = { access_token: 'test', user: { email_confirmed_at: 'confirmed' } };
        return { error: null };
      },
      onAuthStateChange() {},
    },
    functions: {
      invoke: async () => ({
        error: {
          context: new Response(JSON.stringify({ message: 'Falha ao criar checkout.' }), {
            status: 503,
          }),
        },
      }),
    },
  };
  const document = {
    querySelector: (selector) => elements.get(selector),
    querySelectorAll: () => [plan],
    body: { classList: { add() {}, remove() {} } },
  };
  const window = {
    location: { search: '', origin: 'https://faderdeck.com.br' },
    requestAnimationFrame: (fn) => fn(),
  };
  vm.runInNewContext(checkout.replace("import { supabase } from './auth-callback.js';", ''), {
    document,
    window,
    supabase,
    URL,
    URLSearchParams,
    __FADERDECK_VERSION__: '1.0.12',
  });
  await plan.fire('click');
  elements.get('#checkout-auth-email').value = 'buyer@example.com';
  elements.get('#checkout-auth-password').value = 'password';
  await elements.get('#checkout-auth-form').fire('submit', { preventDefault() {} });
  assert.equal(elements.get('#checkout-auth-modal').hidden, true);
  assert.equal(elements.get('#checkout-account-status').textContent, 'Falha ao criar checkout.');
  assert.equal(elements.get('#checkout-retry').hidden, false);
});
