import { supabase } from './auth-callback.js';

const statusElement = document.querySelector('#checkout-account-status');
const authModal = document.querySelector('#checkout-auth-modal');
const authForm = document.querySelector('#checkout-auth-form');
const authEmail = document.querySelector('#checkout-auth-email');
const authPassword = document.querySelector('#checkout-auth-password');
const authConfirm = document.querySelector('#checkout-auth-confirm');
const authConfirmWrap = document.querySelector('#checkout-auth-confirm-wrap');
const authMessage = document.querySelector('#checkout-auth-message');
const authSubmit = document.querySelector('#checkout-auth-submit');
const authModeToggle = document.querySelector('#checkout-auth-mode');
const authDescription = document.querySelector('#checkout-auth-description');
const retryButton = document.querySelector('#checkout-retry');
const resendButton = document.querySelector('#checkout-resend-confirmation');
const authResendButton = document.querySelector('#checkout-auth-resend');
const returnParams = new URLSearchParams(window.location.search);
const returnedOrderNsu = returnParams.get('order_nsu');
const returnedTransactionNsu = returnParams.get('transaction_nsu');
const returnedSlug = returnParams.get('slug');
const siteOrigin = 'https://faderdeck.com.br';
let authMode = 'login';
let requestedPlan = null;
let retryPlan = null;
let confirmationEmail = null;
let emailConfirmed = true;

function offerConfirmation(email) {
  confirmationEmail = email || null;
  resendButton.hidden = !confirmationEmail;
  authResendButton.hidden = !confirmationEmail;
}

function showStatus(message, state = 'info') {
  statusElement.textContent = message;
  statusElement.dataset.state = state;
  retryButton.hidden = state !== 'error' || !retryPlan;
}

function setAuthMessage(message, state = 'error') {
  authMessage.textContent = message;
  authMessage.dataset.state = state;
  authMessage.hidden = !message;
}

function setAuthMode(mode) {
  authMode = mode;
  const signingUp = mode === 'signup';
  authConfirmWrap.hidden = !signingUp;
  authConfirm.required = signingUp;
  authConfirm.disabled = !signingUp;
  authPassword.autocomplete = signingUp ? 'new-password' : 'current-password';
  document.querySelector('#checkout-auth-title').textContent = signingUp
    ? 'Criar sua conta'
    : 'Entre na sua conta';
  authDescription.textContent = signingUp
    ? 'Confirme seu e-mail e depois entre para continuar a compra.'
    : 'Use a conta do FaderDeck para criar o checkout e vincular sua licença.';
  authSubmit.textContent = signingUp ? 'Criar conta' : 'Entrar';
  authModeToggle.textContent = signingUp ? 'Já tenho uma conta' : 'Criar uma conta';
  setAuthMessage('');
}

function openAuthModal(planType = null) {
  requestedPlan = planType;
  authModal.hidden = false;
  document.body.classList.add('auth-modal-open');
  window.requestAnimationFrame(() => authEmail.focus());
}

function closeAuthModal() {
  authModal.hidden = true;
  document.body.classList.remove('auth-modal-open');
  authForm.reset();
  setAuthMessage('');
  setAuthMode('login');
}

function authErrorMessage(error) {
  const message = String(error?.message || '').toLowerCase();
  if (/invalid login credentials|invalid credentials/.test(message)) {
    return 'E-mail ou senha incorretos.';
  }
  if (/email not confirmed/.test(message)) {
    return 'Confirme seu e-mail antes de entrar. Verifique também a pasta de spam.';
  }
  if (/already registered|user already exists/.test(message)) {
    return 'Este e-mail já tem conta. Entre com sua senha.';
  }
  if (/password should be|weak password/.test(message)) {
    return 'A senha não atende aos requisitos de segurança da conta.';
  }
  return error?.message || 'Não foi possível autenticar. Tente novamente.';
}

async function getSession() {
  if (!supabase) throw new Error('A autenticação deste portal não está configurada.');
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

async function errorFromFunctionInvoke(error) {
  let payload = null;
  const response = error?.context;
  try {
    if (response && typeof response.clone === 'function') payload = await response.clone().json();
  } catch {}
  if (response?.status === 426 || payload?.error === 'APP_OUTDATED') {
    return new Error(
      payload?.message ||
        'Esta versão do portal não pode iniciar o checkout. Atualize a página e tente novamente.',
    );
  }
  return new Error(
    payload?.message || payload?.error || error?.message || 'Falha ao criar checkout.',
  );
}

function isInfinitePayCheckoutUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'infinitepay.io' || url.hostname.endsWith('.infinitepay.io')) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

async function startCheckout(planType) {
  const session = await getSession();
  if (!session?.access_token) {
    openAuthModal(planType);
    return;
  }
  if (!session.user?.email_confirmed_at) {
    offerConfirmation(session.user?.email);
    throw new Error('Confirme seu e-mail antes de realizar uma compra.');
  }
  if (!['solo', 'multi'].includes(planType)) throw new Error('Plano inválido.');

  showStatus('Criando um link seguro de pagamento…');
  const appVersion = __FADERDECK_VERSION__;
  const redirectUrl = new URL('/', siteOrigin);
  redirectUrl.searchParams.set('payment', 'complete');
  const { data, error } = await supabase.functions.invoke('create-checkout', {
    body: { plan_type: planType, redirect_url: redirectUrl.toString() },
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      'x-app-version': appVersion,
    },
  });
  if (error) throw await errorFromFunctionInvoke(error);
  if (!data?.checkout_url || !isInfinitePayCheckoutUrl(data.checkout_url)) {
    throw new Error('O provedor não retornou um link de pagamento válido.');
  }
  showStatus('Abrindo o checkout da InfinitePay…');
  window.location.assign(data.checkout_url);
}

async function readPaymentStatus() {
  const session = await getSession();
  if (!session?.access_token) {
    showStatus('Entre na sua conta para consultar seus pedidos e licenças.');
    openAuthModal();
    return;
  }

  showStatus('Consultando o status mais recente no Supabase…');
  let ordersQuery = supabase
    .from('payment_orders')
    .select('order_nsu, plan_type, status, created_at, paid_at')
    .order('created_at', { ascending: false })
    .limit(5);
  if (returnedOrderNsu) ordersQuery = ordersQuery.eq('order_nsu', returnedOrderNsu);
  const { data: orders, error: orderError } = await ordersQuery;
  if (orderError) throw orderError;

  const order = orders?.[0];
  if (order?.status === 'pending') {
    const body = { action: 'reconcile', order_nsu: order.order_nsu };
    if (returnedTransactionNsu) body.transaction_nsu = returnedTransactionNsu;
    if (returnedSlug) body.slug = returnedSlug;
    const { error } = await supabase.functions.invoke('create-checkout', {
      body,
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'x-app-version': __FADERDECK_VERSION__,
      },
    });
    if (error) throw await errorFromFunctionInvoke(error);
    order.status = 'paid';
  }

  const { data: licenses, error: licenseError } = await supabase
    .from('licenses')
    .select('plan_code, max_devices, status, valid_until')
    .eq('status', 'active')
    .order('created_at', { ascending: false })
    .limit(1);
  if (licenseError) throw licenseError;

  const license = licenses?.[0];
  if (order?.status === 'paid' && license) {
    const label = license.plan_code === 'solo_30' ? 'Solo' : 'Multi';
    showStatus(
      `Pagamento confirmado e licença ${label} ativa para ${license.max_devices} dispositivo(s).`,
      'success',
    );
  } else if (order?.status === 'pending') {
    showStatus(
      'Pagamento ainda pendente de confirmação segura. Aguarde alguns segundos e atualize novamente.',
    );
  } else if (license) {
    const label = license.plan_code === 'solo_30' ? 'Solo' : 'Multi';
    showStatus(`Sua licença ${label} está ativa.`, 'success');
  } else if (order?.status === 'canceled') {
    showStatus('Este checkout foi cancelado. Escolha um plano para criar um novo link.', 'error');
  } else {
    showStatus('Nenhum pedido de pagamento foi encontrado nesta conta.');
  }
}

for (const button of document.querySelectorAll('[data-checkout-plan]')) {
  button.addEventListener('click', async () => {
    const planType = button.dataset.checkoutPlan;
    retryPlan = planType;
    const buttons = [...document.querySelectorAll('[data-checkout-plan]')];
    buttons.forEach((item) => (item.disabled = true));
    try {
      await startCheckout(planType);
    } catch (error) {
      showStatus(error.message, 'error');
    } finally {
      buttons.forEach((item) => (item.disabled = !emailConfirmed));
    }
  });
}

document.querySelector('#checkout-refresh-status').addEventListener('click', async () => {
  const button = document.querySelector('#checkout-refresh-status');
  button.disabled = true;
  try {
    await readPaymentStatus();
  } catch (error) {
    showStatus(error.message, 'error');
  } finally {
    button.disabled = false;
  }
});

retryButton.addEventListener('click', () => {
  const button = [...document.querySelectorAll('[data-checkout-plan]')].find(
    (item) => item.dataset.checkoutPlan === retryPlan,
  );
  if (button && !button.disabled) button.click();
});

async function resendConfirmation() {
  if (!supabase || !confirmationEmail) {
    const message = 'Informe seu e-mail no formulário de acesso para reenviar a confirmação.';
    if (authModal.hidden) showStatus(message, 'error');
    else setAuthMessage(message);
    return;
  }
  resendButton.disabled = true;
  authResendButton.disabled = true;
  try {
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: confirmationEmail,
      options: { emailRedirectTo: `${siteOrigin}/` },
    });
    if (error) throw error;
    const message = 'Enviamos um novo link de confirmação. Verifique sua caixa de entrada e spam.';
    if (authModal.hidden) showStatus(message);
    else setAuthMessage(message, 'success');
  } catch (error) {
    if (authModal.hidden) showStatus(authErrorMessage(error), 'error');
    else setAuthMessage(authErrorMessage(error));
  } finally {
    resendButton.disabled = false;
    authResendButton.disabled = false;
  }
}
resendButton.addEventListener('click', resendConfirmation);
authResendButton.addEventListener('click', resendConfirmation);

document.querySelector('#checkout-account-open').addEventListener('click', () => openAuthModal());
document.querySelector('#checkout-auth-close').addEventListener('click', closeAuthModal);
document.querySelector('#checkout-auth-mode').addEventListener('click', () => {
  setAuthMode(authMode === 'login' ? 'signup' : 'login');
});
authModal.addEventListener('click', (event) => {
  if (event.target === authModal) closeAuthModal();
});
authForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!supabase) {
    setAuthMessage('A autenticação do portal não está configurada.');
    return;
  }
  const email = authEmail.value.trim();
  const password = authPassword.value;
  if (authMode === 'signup' && password !== authConfirm.value) {
    setAuthMessage('As senhas não coincidem.');
    return;
  }

  authSubmit.disabled = true;
  authSubmit.textContent = authMode === 'signup' ? 'Criando conta…' : 'Entrando…';
  setAuthMessage('');
  try {
    if (authMode === 'signup') {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: `${siteOrigin}/` },
      });
      if (error) throw error;
      if (!data.session) {
        offerConfirmation(email);
        setAuthMessage(
          'Conta criada. Confirme seu e-mail pelo link enviado e depois volte para entrar.',
          'success',
        );
        return;
      }
    } else {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }

    const planType = requestedPlan;
    closeAuthModal();
    if (planType) await startCheckout(planType);
    else await readPaymentStatus();
  } catch (error) {
    const message = authErrorMessage(error);
    if (/email not confirmed/i.test(String(error?.message || ''))) {
      offerConfirmation(email);
    }
    if (authModal.hidden) showStatus(message, 'error');
    else setAuthMessage(message);
  } finally {
    authSubmit.disabled = false;
    authSubmit.textContent = authMode === 'signup' ? 'Criar conta' : 'Entrar';
  }
});

if (!supabase) {
  for (const button of document.querySelectorAll('[data-checkout-plan]')) button.disabled = true;
  showStatus(
    'Checkout web indisponível: configure as variáveis públicas do Supabase no build do site.',
    'error',
  );
} else {
  supabase.auth.onAuthStateChange((_event, session) => {
    emailConfirmed = !session || Boolean(session.user?.email_confirmed_at);
    for (const button of document.querySelectorAll('[data-checkout-plan]')) {
      button.disabled = !emailConfirmed;
    }
    if (!emailConfirmed) {
      offerConfirmation(session.user?.email);
      showStatus('Confirme seu e-mail antes de realizar uma compra.', 'error');
    } else if (session?.user?.email_confirmed_at) {
      offerConfirmation(null);
    }
    if (session?.user?.email) {
      document.querySelector('#checkout-account-open').textContent = 'Conta conectada';
    } else {
      document.querySelector('#checkout-account-open').textContent = 'Entrar na minha conta';
    }
  });
  if (new URLSearchParams(window.location.search).get('payment') === 'complete') {
    readPaymentStatus().catch((error) => showStatus(error.message, 'error'));
  }
}
