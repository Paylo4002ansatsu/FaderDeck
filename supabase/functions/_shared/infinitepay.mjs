export const INFINITEPAY_LINKS_URL = 'https://api.checkout.infinitepay.io/links';
export const INFINITEPAY_PAYMENT_CHECK_URL = 'https://api.checkout.infinitepay.io/payment_check';

export const PLAN_CATALOG = Object.freeze({
  solo: Object.freeze({
    amountCents: 3000,
    planCode: 'solo_30',
    maxDevices: 1,
    description: 'Licença FaderDeck Solo (1 dispositivo)',
  }),
  multi: Object.freeze({
    amountCents: 5000,
    planCode: 'multi_50',
    maxDevices: 2,
    description: 'Licença FaderDeck Multi (até 2 dispositivos)',
  }),
});

export class CheckoutServiceError extends Error {
  constructor(message, status = 500, code = 'CHECKOUT_FAILED') {
    super(message);
    this.name = 'CheckoutServiceError';
    this.status = status;
    this.code = code;
  }
}

export function getPlan(planType) {
  return Object.hasOwn(PLAN_CATALOG, planType) ? PLAN_CATALOG[planType] : null;
}

export function createOrderNsu({ now = Date.now, randomUUID = () => crypto.randomUUID() } = {}) {
  return `FD-${now()}-${randomUUID().slice(0, 8)}`;
}

export function buildCheckoutPayload({
  planType,
  handle,
  orderNsu,
  customerEmail,
  webhookUrl,
  redirectUrl,
  now = Date.now,
}) {
  const plan = getPlan(planType);
  if (!plan) throw new CheckoutServiceError('Plano inválido.', 400, 'INVALID_PLAN');
  if (![handle, orderNsu, customerEmail, webhookUrl, redirectUrl].every(isNonEmptyString)) {
    throw new CheckoutServiceError('Dados de checkout incompletos.', 400, 'INVALID_CHECKOUT');
  }
  return {
    handle: handle.trim(),
    order_nsu: orderNsu,
    items: [{ quantity: 1, price: plan.amountCents, description: plan.description }],
    customer: { email: customerEmail.trim().toLowerCase() },
    webhook: { url: webhookUrl, events: ['paid'] },
    redirect_url: redirectUrl,
    options: {
      single_payment: true,
      valid_until: new Date(now() + 60 * 60 * 1000).toISOString(),
      payment_methods_enabled: ['credit_card', 'pix'],
    },
  };
}

export function extractCheckoutUrl(responseBody) {
  const value = responseBody?.checkout_url ?? responseBody?.link ?? responseBody?.url;
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      !(url.hostname === 'infinitepay.io' || url.hostname.endsWith('.infinitepay.io')) ||
      url.username ||
      url.password
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function isConfirmedPayment(response, expectedAmountCents) {
  return (
    response?.success === true &&
    response?.paid === true &&
    Number.isSafeInteger(response?.amount) &&
    response.amount === expectedAmountCents
  );
}

export function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}
