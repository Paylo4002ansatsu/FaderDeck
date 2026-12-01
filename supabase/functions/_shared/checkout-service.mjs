import {
  buildCheckoutPayload,
  CheckoutServiceError,
  createOrderNsu,
  extractCheckoutUrl,
  getPlan,
  INFINITEPAY_LINKS_URL,
} from './infinitepay.mjs';

export async function assertCheckoutEligible({ supabase, customerId, planType, now = Date.now() }) {
  const { data, error } = await supabase
    .from('licenses')
    .select('plan_code, valid_from, valid_until')
    .eq('customer_id', customerId)
    .eq('status', 'active');
  if (error) throw error;

  const active = (data || []).filter(
    (license) =>
      Date.parse(license.valid_from) <= now &&
      (license.valid_until === null || Date.parse(license.valid_until) > now),
  );
  const plan = active.some((license) => license.plan_code === 'multi_50')
    ? 'Multi'
    : active.some((license) => license.plan_code === 'solo_30') && planType === 'solo'
      ? 'Solo'
      : null;
  if (plan) {
    throw new CheckoutServiceError(
      `Esta conta já possui a licença ${plan} ativa.`,
      409,
      'LICENSE_ALREADY_ACTIVE',
    );
  }
}

export async function createCheckoutOrder({
  supabase,
  user,
  customer,
  planType,
  handle,
  apiKey,
  webhookUrl,
  redirectUrl,
  fetchImpl = fetch,
  orderNsuFactory = createOrderNsu,
}) {
  const plan = getPlan(planType);
  if (!plan) throw new CheckoutServiceError('Plano inválido.', 400, 'INVALID_PLAN');
  if (!supabase || !user?.id || !customer?.email || !apiKey || !handle) {
    throw new CheckoutServiceError('Checkout indisponível neste momento.', 503, 'CHECKOUT_CONFIG');
  }

  const orderNsu = orderNsuFactory();
  const insertResult = await supabase.from('payment_orders').insert({
    order_nsu: orderNsu,
    user_id: user.id,
    plan_type: planType,
    amount_cents: plan.amountCents,
    status: 'pending',
  });
  if (insertResult.error) throw insertResult.error;

  try {
    const payload = buildCheckoutPayload({
      planType,
      handle,
      orderNsu,
      customerEmail: customer.email,
      webhookUrl,
      redirectUrl,
    });
    const response = await fetchImpl(INFINITEPAY_LINKS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new CheckoutServiceError(
        'O provedor não conseguiu criar o checkout.',
        502,
        'PROVIDER_ERROR',
      );
    }

    let responseBody;
    try {
      responseBody = await response.json();
    } catch {
      throw new CheckoutServiceError(
        'Resposta inválida do provedor de pagamento.',
        502,
        'PROVIDER_ERROR',
      );
    }
    const checkoutUrl = extractCheckoutUrl(responseBody);
    if (!checkoutUrl) {
      throw new CheckoutServiceError(
        'O provedor não retornou um link de checkout válido.',
        502,
        'PROVIDER_ERROR',
      );
    }

    const updateResult = await supabase
      .from('payment_orders')
      .update({
        checkout_url: checkoutUrl,
        slug: typeof responseBody.slug === 'string' ? responseBody.slug : null,
      })
      .eq('order_nsu', orderNsu)
      .eq('user_id', user.id);
    if (updateResult.error) throw updateResult.error;

    return { checkout_url: checkoutUrl, order_nsu: orderNsu };
  } catch (error) {
    const cancellation = await supabase
      .from('payment_orders')
      .update({ status: 'canceled' })
      .eq('order_nsu', orderNsu)
      .eq('user_id', user.id)
      .eq('status', 'pending');
    if (cancellation.error) {
      console.error('Failed to cancel checkout order', cancellation.error);
    }
    throw error;
  }
}
