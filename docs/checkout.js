import { supabase } from './auth-callback.js';
import { trapDialogKeys } from './dialog.js';

const statusBar = document.querySelector('.checkout-portal-status');
const statusElement = document.querySelector('#checkout-account-status');
const statusFeedback = document.querySelector('#checkout-status-feedback');
const authModal = document.querySelector('#checkout-auth-modal');
const authForm = document.querySelector('#checkout-auth-form');
const authEmail = document.querySelector('#checkout-auth-email');
const authPassword = document.querySelector('#checkout-auth-password');
const authName = document.querySelector('#checkout-auth-name');
const authNameWrap = document.querySelector('#checkout-name-wrap');
const authFields = document.querySelector('#checkout-auth-fields');
const terms = document.querySelector('#checkout-terms');
const termsWrap = document.querySelector('#checkout-terms-wrap');
const signedIn = document.querySelector('#checkout-signed-in');
const signedInEmail = document.querySelector('#checkout-signed-in-email');
const switchAccount = document.querySelector('#checkout-switch-account');
const upgradeBadge = document.querySelector('#checkout-upgrade');
const planInputs = [...document.querySelectorAll('input[name="checkout-plan"]')];
const authMessage = document.querySelector('#checkout-auth-message');
const authSubmit = document.querySelector('#checkout-auth-submit');
const authModeToggle = document.querySelector('#checkout-auth-mode');
const authDescription = document.querySelector('#checkout-auth-description');
const retryButton = document.querySelector('#checkout-retry');
const resendButton = document.querySelector('#checkout-resend-confirmation');
const confirmedButton = document.querySelector('#checkout-confirmed');
const refreshButton = document.querySelector('#checkout-refresh-status');
const accountButton = document.querySelector('#checkout-account-open');
const signOutButton = document.querySelector('#checkout-account-signout');
const authResendButton = document.querySelector('#checkout-auth-resend');
const planButtons = [...document.querySelectorAll('[data-checkout-plan]')];
const returnParams = new URLSearchParams(window.location.search);
let returnedOrderNsu = returnParams.get('order_nsu');
let returnedTransactionNsu = returnParams.get('transaction_nsu');
let returnedSlug = returnParams.get('slug');
let returnPending = returnParams.get('payment') === 'complete';
const siteOrigin = 'https://faderdeck.com.br';
const legalVersion = '2026-12-01';
const linkLifetimeMs = 60 * 60 * 1000;
const resendCooldownMs = 60 * 1000;
let authMode = 'signup';
let requestedPlan = null;
let activePlan = null;
let modalLookupGeneration = 0;
let licenseCheckReady = false;
let confirmationEmail = null;
let currentUser = null;
let pendingOrder = null;
let statusError = null;
let retryAction = null;
let busy = false;
let resendUntil = 0;
let resendTimer = null;
let pendingTimer = null;
let lookupGeneration = 0;
let modalOpener = null;

function setFeedback(message = '', state = 'info') {
  statusFeedback.textContent = message;
  statusFeedback.dataset.state = state;
  statusFeedback.hidden = !message;
}

function renderStatus() {
  const state = statusError
    ? 'error'
    : !currentUser
      ? 'logged_out'
      : !currentUser.email_confirmed_at
        ? 'unconfirmed_email'
        : pendingOrder
          ? 'pending_payment'
          : 'ready';
  statusBar.hidden = !currentUser;
  statusBar.dataset.state = state;
  const messages = {
    logged_out: 'Crie uma conta gratuita ou entre para vincular sua licença ao seu perfil.',
    unconfirmed_email: `Confirme o link enviado para ${currentUser?.email || 'seu e-mail'} para habilitar a compra.`,
    ready: `Conectado como ${currentUser?.email || 'sua conta'}`,
    pending_payment:
      'Checkout aberto em outra aba. Assim que concluir o pagamento, sua licença será ativada automaticamente.',
    error: statusError,
  };
  statusElement.textContent = messages[state];
  accountButton.hidden = state !== 'logged_out';
  signOutButton.hidden = state !== 'ready';
  resendButton.hidden = state !== 'unconfirmed_email';
  confirmedButton.hidden = state !== 'unconfirmed_email';
  refreshButton.hidden = state !== 'pending_payment';
  retryButton.hidden = state !== 'error';
  const seconds = Math.max(0, Math.ceil((resendUntil - Date.now()) / 1000));
  resendButton.textContent = seconds ? `Reenviar em ${seconds}s` : 'Reenviar e-mail';
  resendButton.disabled = busy || seconds > 0;
  authResendButton.disabled = busy || seconds > 0;
  confirmedButton.disabled = busy;
  refreshButton.disabled = busy;
  retryButton.disabled = busy || !retryAction;
  signOutButton.disabled = busy;
  for (const button of planButtons) {
    button.disabled = !supabase || busy || Boolean(currentUser && !currentUser.email_confirmed_at);
  }
}

function showError(error, retry) {
  statusError = error?.message || 'Não foi possível concluir a operação. Tente novamente.';
  retryAction = retry;
  setFeedback();
  renderStatus();
}

function clearError() {
  statusError = null;
  retryAction = null;
  setFeedback();
  renderStatus();
}

function offerConfirmation(email) {
  confirmationEmail = email || null;
  authResendButton.hidden = !confirmationEmail;
}

function setAuthMessage(message, state = 'error') {
  authMessage.textContent = message;
  authMessage.dataset.state = state;
  authMessage.hidden = !message;
}

function setAuthMode(mode) {
  authMode = mode;
  const signingUp = mode === 'signup';
  const loggedIn = Boolean(currentUser);
  authFields.hidden = loggedIn;
  signedIn.hidden = !loggedIn;
  signedInEmail.textContent = loggedIn ? `Conectado como ${currentUser.email}` : '';
  authNameWrap.hidden = !signingUp;
  authName.required = signingUp && !loggedIn;
  authName.disabled = !signingUp || loggedIn;
  authEmail.disabled = loggedIn;
  authPassword.disabled = loggedIn;
  const needsAcceptance = (signingUp && !loggedIn) || Boolean(requestedPlan);
  termsWrap.hidden = !needsAcceptance;
  terms.required = needsAcceptance;
  terms.disabled = !needsAcceptance;
  authPassword.autocomplete = signingUp ? 'new-password' : 'current-password';
  authPassword.minLength = signingUp && !loggedIn ? 8 : 0;
  if (signingUp && !loggedIn) {
    authPassword.pattern = '(?=.*[a-zA-Z])(?=.*[0-9]).{8,}';
    authPassword.title = 'Use pelo menos 8 caracteres, com letras e números.';
  } else {
    authPassword.removeAttribute('pattern');
    authPassword.removeAttribute('title');
  }
  document.querySelector('#checkout-password-label').textContent = signingUp
    ? 'Crie uma senha'
    : 'Senha';
  document.querySelector('#checkout-password-note').hidden = !signingUp;
  authDescription.textContent = signingUp
    ? 'Crie sua conta para continuar.'
    : 'Use a conta do FaderDeck para criar o checkout e vincular sua licença.';
  authSubmit.textContent = requestedPlan
    ? 'Continuar para pagamento'
    : signingUp
      ? 'Criar conta'
      : 'Entrar';
  authModeToggle.hidden = loggedIn;
  authModeToggle.textContent = signingUp
    ? 'Já comprou ou já tem conta? Acesse sua conta'
    : 'Ainda não tem conta? Crie sua conta';
  setAuthMessage('');
  renderLicenseChoice();
}

function openAuthModal(planType = null) {
  if (authModal.hidden) modalOpener = document.activeElement;
  requestedPlan = planType;
  activePlan = null;
  licenseCheckReady = !currentUser;
  for (const input of planInputs) input.checked = input.value === (planType || 'solo');
  setAuthMode(planType ? 'signup' : 'login');
  authModal.hidden = false;
  document.body.classList.add('auth-modal-open');
  window.requestAnimationFrame(() => (currentUser ? authSubmit : authEmail).focus());
  if (currentUser) refreshModalLicense();
}

function closeAuthModal() {
  authModal.hidden = true;
  document.body.classList.remove('auth-modal-open');
  authForm.reset();
  modalLookupGeneration += 1;
  setAuthMessage('');
  setAuthMode('login');
  if (modalOpener?.isConnected) modalOpener.focus();
  modalOpener = null;
}

function authErrorMessage(error) {
  const message = String(error?.message || '').toLowerCase();
  if (/invalid login credentials|invalid credentials/.test(message))
    return 'E-mail ou senha incorretos.';
  if (/email not confirmed/.test(message)) {
    return 'Confirme seu e-mail antes de entrar. Verifique também a pasta de spam.';
  }
  if (
    error?.code === 'user_already_exists' ||
    /already registered|user already exists/.test(message)
  )
    return 'Este e-mail já possui uma conta cadastrada. Faça login para continuar ou fazer upgrade.';
  if (error?.code === 'weak_password' || /password should be|weak password/.test(message))
    return 'Use pelo menos 8 caracteres, com letras e números.';
  return error?.message || 'Não foi possível autenticar. Tente novamente.';
}

function renderLicenseChoice() {
  const planType = planInputs.find((input) => input.checked)?.value;
  upgradeBadge.hidden = activePlan !== 'solo';
  const blocked = activePlan === 'multi' || (activePlan === 'solo' && planType === 'solo');
  if (blocked) {
    setAuthMessage(
      `Esta conta já possui a licença ${activePlan === 'solo' ? 'Solo' : 'Multi'} ativa.`,
    );
  } else if (authMessage.textContent.startsWith('Esta conta já possui a licença')) {
    setAuthMessage('');
  }
  authSubmit.disabled = blocked || !licenseCheckReady;
}

async function getActivePlan() {
  const { data, error } = await supabase
    .from('licenses')
    .select('plan_code, valid_from, valid_until, customers!inner(auth_user_id)')
    .eq('status', 'active')
    .eq('customers.auth_user_id', currentUser.id);
  if (error) throw error;
  const now = Date.now();
  const active = (data || []).filter(
    (license) =>
      Date.parse(license.valid_from) <= now &&
      (license.valid_until === null || Date.parse(license.valid_until) > now),
  );
  if (active.some((license) => license.plan_code === 'multi_50')) return 'multi';
  if (active.some((license) => license.plan_code === 'solo_30')) return 'solo';
  return null;
}

async function refreshModalLicense() {
  const generation = ++modalLookupGeneration;
  const userId = currentUser?.id;
  licenseCheckReady = false;
  authSubmit.disabled = true;
  try {
    const plan = await getActivePlan();
    if (generation !== modalLookupGeneration || currentUser?.id !== userId || authModal.hidden)
      return;
    activePlan = plan;
    licenseCheckReady = true;
    renderLicenseChoice();
  } catch {
    if (generation !== modalLookupGeneration || authModal.hidden) return;
    setAuthMessage('Não foi possível verificar sua licença. Feche e abra novamente para tentar.');
    authSubmit.disabled = true;
  }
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
  } catch {
    console.warn('Não foi possível ler os detalhes do erro do checkout.');
  }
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

function openCheckoutWindow() {
  const popup = window.open('about:blank', '_blank');
  if (popup) popup.opener = null;
  return popup;
}

function clearPaymentReturn() {
  const url = new URL(window.location.href);
  for (const key of ['payment', 'order_nsu', 'transaction_nsu', 'slug']) {
    url.searchParams.delete(key);
  }
  window.history.replaceState(window.history.state, document.title, url.toString());
  returnPending = false;
  returnedOrderNsu = null;
  returnedTransactionNsu = null;
  returnedSlug = null;
}

function setPendingOrder(order) {
  if (pendingTimer) window.clearTimeout(pendingTimer);
  pendingTimer = null;
  pendingOrder = order;
  if (order?.created_at) {
    const remaining = Date.parse(order.created_at) + linkLifetimeMs - Date.now();
    if (Number.isFinite(remaining) && remaining > 0) {
      pendingTimer = window.setTimeout(() => {
        pendingOrder = null;
        pendingTimer = null;
        renderStatus();
      }, remaining);
    } else {
      pendingOrder = null;
    }
  }
  renderStatus();
}

async function loadPendingOrder() {
  const generation = ++lookupGeneration;
  const userId = currentUser?.id;
  if (!userId || !currentUser.email_confirmed_at) return;
  const cutoff = new Date(Date.now() - linkLifetimeMs).toISOString();
  const { data, error } = await supabase
    .from('payment_orders')
    .select('order_nsu, status, created_at')
    .eq('user_id', userId)
    .eq('status', 'pending')
    .gte('created_at', cutoff)
    .not('checkout_url', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1);
  if (generation !== lookupGeneration || currentUser?.id !== userId) return;
  if (error) throw error;
  setPendingOrder(data?.[0] || null);
}

async function refreshPendingOrder() {
  clearError();
  try {
    await loadPendingOrder();
  } catch (error) {
    showError(error, refreshPendingOrder);
  }
}

async function startCheckout(planType, popup) {
  const session = await getSession();
  if (!session?.access_token) {
    popup?.close();
    openAuthModal(planType);
    return;
  }
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData?.user) throw new Error('Não foi possível verificar sua conta.');
  currentUser = userData.user;
  if (!currentUser.email_confirmed_at) {
    popup?.close();
    offerConfirmation(currentUser.email);
    setAuthMessage('Confirme seu e-mail antes de continuar para o pagamento.');
    renderStatus();
    return;
  }
  if (!['solo', 'multi'].includes(planType)) throw new Error('Plano inválido.');
  const ownedPlan = await getActivePlan();
  if (ownedPlan === 'multi' || (ownedPlan === 'solo' && planType === 'solo')) {
    throw new Error(
      `Esta conta já possui a licença ${ownedPlan === 'solo' ? 'Solo' : 'Multi'} ativa.`,
    );
  }
  if (!popup || popup.closed) {
    throw new Error('Não foi possível abrir o checkout. Permita pop-ups e tente novamente.');
  }

  const { error: acceptanceError } = await supabase.auth.updateUser({
    data: { legal_acceptance: { version: legalVersion, accepted_at: new Date().toISOString() } },
  });
  if (acceptanceError) throw new Error('Não foi possível registrar o aceite. Tente novamente.');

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
  if (typeof data.order_nsu !== 'string' || !data.order_nsu.trim()) {
    throw new Error('O provedor não retornou um identificador de pedido válido.');
  }
  if (popup.closed) throw new Error('A aba do checkout foi fechada. Tente novamente.');
  popup.location.replace(data.checkout_url);
  lookupGeneration += 1;
  if (returnPending) clearPaymentReturn();
  setPendingOrder({
    order_nsu: data.order_nsu,
    status: 'pending',
    created_at: new Date().toISOString(),
  });
}

async function handlePlan(planType) {
  clearError();
  openAuthModal(planType);
}

async function isNewCheckoutAccount(user, order, license) {
  if (user.user_metadata?.checkout_signup !== true) return false;
  const licenseCreatedAt = Date.parse(license.created_at);
  const orderCreatedAt = Date.parse(order.created_at);
  if (!Number.isFinite(licenseCreatedAt) || !Number.isFinite(orderCreatedAt)) {
    throw new Error('Datas do pedido ou da licença indisponíveis.');
  }
  if (licenseCreatedAt < orderCreatedAt) return false;
  const [trials, previousOrders] = await Promise.all([
    supabase
      .from('trials')
      .select('id, customers!inner(auth_user_id)')
      .eq('customers.auth_user_id', user.id)
      .limit(1),
    supabase
      .from('payment_orders')
      .select('order_nsu')
      .eq('user_id', user.id)
      .in('status', ['paid', 'refunded'])
      .neq('order_nsu', order.order_nsu)
      .limit(1),
  ]);
  if (trials.error) throw trials.error;
  if (previousOrders.error) throw previousOrders.error;
  return trials.data.length === 0 && previousOrders.data.length === 0;
}

function showPaymentConfirmation(label, email, accountType) {
  const feedback = document.querySelector('#auth-feedback');
  document.querySelector('#auth-confirmation-resend').hidden = true;
  document.querySelector('#auth-feedback-message').textContent =
    `Pagamento confirmado. Sua licença ${label} está ativa.`;
  const instructions = document.querySelector('#payment-confirmation-instructions');
  instructions.textContent =
    accountType === 'new'
      ? 'Baixe o FaderDeck, abra o programa e entre com o e-mail e senha que você acabou de cadastrar.'
      : accountType === 'existing'
        ? `Sua licença já está vinculada à conta ${email}. Volte ao FaderDeck aberto no seu computador e clique em 'Atualizar licença' (ou entre novamente com seu e-mail e senha).`
        : 'Não foi possível identificar o histórico da conta. Abra o FaderDeck no computador e entre com seu e-mail e senha ou baixe o instalador se precisar.';
  document.querySelector('#payment-confirmation-details').hidden = false;
  document.querySelector('#payment-new-downloads').hidden = accountType !== 'new';
  document.querySelector('#payment-redownload').hidden = accountType === 'new';
  document.querySelector('#payment-session-warning').hidden = true;
  for (const platform of ['windows', 'mac']) {
    const source = document.querySelector(`#download-${platform}`);
    document.querySelector(`#payment-download-${platform}`).href =
      source.getAttribute('href') || '#downloads';
  }
  feedback.dataset.state = 'success';
  feedback.hidden = false;
}

async function readPaymentStatus() {
  const session = await getSession();
  if (!session?.access_token) {
    openAuthModal();
    return;
  }
  const user = session.user;
  if (!user?.id || !user.email || currentUser?.id !== user.id) {
    throw new Error('Não foi possível verificar a conta desta sessão. Entre novamente.');
  }
  let ordersQuery = supabase
    .from('payment_orders')
    .select('order_nsu, plan_type, status, created_at, paid_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(1);
  const orderNsu = returnPending ? returnedOrderNsu : pendingOrder?.order_nsu;
  if (orderNsu) ordersQuery = ordersQuery.eq('order_nsu', orderNsu);
  const { data: orders, error: orderError } = await ordersQuery;
  if (orderError) throw orderError;
  const order = orders?.[0];
  if (order?.status === 'pending') {
    const body = { action: 'reconcile', order_nsu: order.order_nsu };
    if (returnPending && returnedTransactionNsu) body.transaction_nsu = returnedTransactionNsu;
    if (returnPending && returnedSlug) body.slug = returnedSlug;
    const { data, error } = await supabase.functions.invoke('create-checkout', {
      body,
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'x-app-version': __FADERDECK_VERSION__,
      },
    });
    if (error) throw await errorFromFunctionInvoke(error);
    if (data?.paid !== true) throw new Error('Pagamento ainda não confirmado. Tente novamente.');
    order.status = 'paid';
  }

  const { data: licenses, error: licenseError } = await supabase
    .from('licenses')
    .select(
      'plan_code, max_devices, status, valid_from, valid_until, created_at, customers!inner(auth_user_id)',
    )
    .eq('status', 'active')
    .eq('customers.auth_user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(1);
  if (licenseError) throw licenseError;
  const license = licenses?.[0];
  const now = Date.now();
  const activeLicense =
    license &&
    Date.parse(license.valid_from) <= now &&
    (license.valid_until === null || Date.parse(license.valid_until) > now);
  if (order?.status === 'paid' && !activeLicense) {
    throw new Error(
      'Pagamento confirmado, mas a licença ainda não está disponível. Tente novamente.',
    );
  }
  if (
    order?.status === 'paid' &&
    (!['solo', 'multi'].includes(order.plan_type) ||
      license.plan_code !== (order.plan_type === 'solo' ? 'solo_30' : 'multi_50'))
  ) {
    throw new Error(
      'Pagamento confirmado, mas a licença do plano ainda não está disponível. Tente novamente.',
    );
  }
  if (order?.status === 'canceled') {
    throw new Error('Este checkout foi cancelado. Escolha um plano para criar um novo link.');
  }
  if (order?.status === 'refunded') {
    throw new Error(
      'Este pagamento foi reembolsado. Escolha um plano para iniciar uma nova compra.',
    );
  }
  if (!order && !activeLicense)
    throw new Error('Nenhum pedido de pagamento foi encontrado nesta conta.');
  if (order?.status === 'paid') {
    let accountType;
    try {
      accountType = (await isNewCheckoutAccount(user, order, license)) ? 'new' : 'existing';
    } catch (error) {
      console.warn('Não foi possível verificar o histórico da conta:', error);
      accountType = 'unknown';
    }
    if (currentUser?.id !== user.id) {
      throw new Error('A conta mudou durante a verificação. Entre novamente para continuar.');
    }
    showPaymentConfirmation(order.plan_type === 'solo' ? 'Solo' : 'Multi', user.email, accountType);
    const { error: signOutError } = await supabase.auth.signOut({ scope: 'local' });
    if (signOutError) {
      const warning = document.querySelector('#payment-session-warning');
      warning.textContent = 'Não foi possível encerrar a sessão web. Tente novamente.';
      warning.hidden = false;
      throw new Error(warning.textContent);
    }
    currentUser = null;
  } else if (activeLicense) {
    const label = license.plan_code === 'solo_30' ? 'Solo' : 'Multi';
    const feedback = document.querySelector('#auth-feedback');
    document.querySelector('#auth-confirmation-resend').hidden = true;
    document.querySelector('#payment-confirmation-details').hidden = true;
    document.querySelector('#auth-feedback-message').textContent =
      `Sua licença ${label} está ativa.`;
    feedback.dataset.state = 'success';
    feedback.hidden = false;
  }
  lookupGeneration += 1;
  setPendingOrder(null);
  if (returnPending) clearPaymentReturn();
  renderStatus();
}

async function verifyPayment() {
  if (busy) return;
  clearError();
  busy = true;
  renderStatus();
  try {
    await readPaymentStatus();
  } catch (error) {
    showError(error, verifyPayment);
  } finally {
    busy = false;
    renderStatus();
  }
}

for (const button of planButtons) {
  button.addEventListener('click', () => handlePlan(button.dataset.checkoutPlan));
}
refreshButton.addEventListener('click', verifyPayment);
retryButton.addEventListener('click', () => retryAction?.());

function updateResendCooldown() {
  renderStatus();
  if (Date.now() < resendUntil) {
    resendTimer = window.setTimeout(updateResendCooldown, 1000);
  } else {
    resendTimer = null;
  }
}

async function resendConfirmation() {
  if (!supabase || !confirmationEmail) {
    setAuthMessage('Informe seu e-mail no formulário de acesso para reenviar a confirmação.');
    return;
  }
  busy = true;
  renderStatus();
  try {
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: confirmationEmail,
      options: { emailRedirectTo: `${siteOrigin}/` },
    });
    if (error) throw error;
    const message = 'Enviamos um novo link. Verifique sua caixa de entrada e spam.';
    if (authModal.hidden) setFeedback(message);
    else setAuthMessage(message, 'success');
    resendUntil = Date.now() + resendCooldownMs;
    if (resendTimer) window.clearTimeout(resendTimer);
    updateResendCooldown();
  } catch (error) {
    if (authModal.hidden) setFeedback(authErrorMessage(error), 'error');
    else setAuthMessage(authErrorMessage(error));
  } finally {
    busy = false;
    renderStatus();
  }
}
resendButton.addEventListener('click', resendConfirmation);
authResendButton.addEventListener('click', resendConfirmation);

confirmedButton.addEventListener('click', async () => {
  busy = true;
  setFeedback();
  renderStatus();
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    if (!data?.user) throw new Error('Não foi possível verificar sua conta.');
    currentUser = data.user;
    offerConfirmation(currentUser.email_confirmed_at ? null : currentUser.email);
    if (currentUser.email_confirmed_at) await loadPendingOrder();
    else setFeedback('O e-mail ainda não foi confirmado. Verifique o link recebido.');
  } catch (error) {
    setFeedback(authErrorMessage(error), 'error');
  } finally {
    busy = false;
    renderStatus();
  }
});

accountButton.addEventListener('click', () => openAuthModal());
signOutButton.addEventListener('click', async () => {
  busy = true;
  renderStatus();
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    lookupGeneration += 1;
    currentUser = null;
    setPendingOrder(null);
    offerConfirmation(null);
    clearError();
  } catch (error) {
    showError(error, () => signOutButton.click());
  } finally {
    busy = false;
    renderStatus();
  }
});
document.querySelector('#checkout-auth-close').addEventListener('click', closeAuthModal);
for (const input of planInputs) {
  input.addEventListener('change', () => {
    if (requestedPlan) requestedPlan = input.value;
    renderLicenseChoice();
  });
}
switchAccount.addEventListener('click', async () => {
  switchAccount.disabled = true;
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    currentUser = null;
    activePlan = null;
    licenseCheckReady = true;
    setAuthMode('login');
    authEmail.focus();
  } catch (error) {
    setAuthMessage(authErrorMessage(error));
  } finally {
    switchAccount.disabled = false;
  }
});
authModeToggle.addEventListener('click', () =>
  setAuthMode(authMode === 'login' ? 'signup' : 'login'),
);
authModal.addEventListener('click', (event) => {
  if (event.target === authModal) closeAuthModal();
});
authModal.addEventListener('keydown', (event) => trapDialogKeys(event, authModal, closeAuthModal));
authForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!supabase) {
    setAuthMessage('A autenticação do portal não está configurada.');
    return;
  }
  const email = authEmail.value.trim();
  const password = authPassword.value;
  if (!currentUser && authMode === 'signup' && !authName.value.trim()) {
    setAuthMessage('Informe seu nome completo.');
    return;
  }
  const planType = requestedPlan;
  const popup = planType ? openCheckoutWindow() : null;
  authSubmit.disabled = true;
  authSubmit.textContent = authMode === 'signup' ? 'Criando conta…' : 'Entrando…';
  setAuthMessage('');
  try {
    if (!currentUser && authMode === 'signup') {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: `${siteOrigin}/`,
          data: {
            full_name: authName.value.trim(),
            legal_acceptance: { version: legalVersion, accepted_at: new Date().toISOString() },
            checkout_signup: Boolean(planType),
          },
        },
      });
      if (error) throw error;
      if (Array.isArray(data.user?.identities) && data.user.identities.length === 0) {
        const duplicate = new Error('User already exists');
        duplicate.code = 'user_already_exists';
        throw duplicate;
      }
      if (!data.session) {
        popup?.close();
        offerConfirmation(email);
        setAuthMessage(
          'Conta criada. Confirme seu e-mail pelo link enviado e depois volte para entrar.',
          'success',
        );
        return;
      }
    } else if (!currentUser) {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }

    const session = await getSession();
    currentUser = session?.user || null;
    renderStatus();
    if (planType) {
      clearError();
      await startCheckout(planType, popup);
      if (pendingOrder) closeAuthModal();
    } else await loadPendingOrder();
    if (!planType) closeAuthModal();
  } catch (error) {
    popup?.close();
    const message = authErrorMessage(error);
    if (
      error?.code === 'user_already_exists' ||
      /already registered|user already exists/i.test(error?.message || '')
    ) {
      setAuthMode('login');
    }
    if (/email not confirmed/i.test(String(error?.message || ''))) offerConfirmation(email);
    if (authModal.hidden) {
      showError(new Error(message), planType ? () => handlePlan(planType) : refreshPendingOrder);
    } else {
      setAuthMessage(message);
      if (currentUser && !message.startsWith('Esta conta já possui a licença')) {
        showError(new Error(message), planType ? () => handlePlan(planType) : refreshPendingOrder);
      }
    }
  } finally {
    authSubmit.textContent = requestedPlan
      ? 'Continuar para pagamento'
      : authMode === 'signup'
        ? 'Criar conta'
        : 'Entrar';
    renderLicenseChoice();
    renderStatus();
  }
});

if (!supabase) {
  showError(
    new Error(
      'Checkout web indisponível: configure as variáveis públicas do Supabase no build do site.',
    ),
    () => window.location.reload(),
  );
} else {
  supabase.auth.onAuthStateChange((_event, session) => {
    const previousUserId = currentUser?.id;
    const previousConfirmation = currentUser?.email_confirmed_at;
    currentUser = session?.user || null;
    if (
      previousUserId !== currentUser?.id ||
      previousConfirmation !== currentUser?.email_confirmed_at
    ) {
      setFeedback();
    }
    if (previousUserId !== currentUser?.id) {
      lookupGeneration += 1;
      setPendingOrder(null);
      modalLookupGeneration += 1;
      activePlan = null;
      licenseCheckReady = !currentUser;
      if (!authModal.hidden) {
        setAuthMode(authMode);
        if (currentUser) window.setTimeout(refreshModalLicense, 0);
      }
    }
    offerConfirmation(currentUser && !currentUser.email_confirmed_at ? currentUser.email : null);
    renderStatus();
    if (currentUser?.email_confirmed_at) {
      const userId = currentUser.id;
      window.setTimeout(() => {
        if (statusError || currentUser?.id !== userId) return;
        const action = returnPending ? verifyPayment : refreshPendingOrder;
        action();
      }, 0);
    }
  });
  window.addEventListener('focus', () => {
    if (currentUser?.email_confirmed_at && !statusError && !busy) refreshPendingOrder();
  });
  renderStatus();
}
