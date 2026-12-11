import {
  INFINITEPAY_PAYMENT_CHECK_URL,
  isConfirmedPayment,
  isNonEmptyString,
} from './infinitepay.mjs';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Content-Type': 'application/json',
    },
  });
}

function textOrNull(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function createInfinitePayWebhookHandler({
  createPrivilegedClient,
  getEnv = (name) => Deno.env.get(name),
  fetchImpl = fetch,
  logError = (...args) => console.error(...args),
}) {
  return async function handleInfinitePayWebhook(request) {
    if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);

    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse({ error: 'Invalid JSON payload' }, 400);
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return jsonResponse({ error: 'Invalid webhook payload' }, 400);
    }

    const nested =
      payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
        ? payload.data
        : payload;
    const orderNsu = textOrNull(nested.order_nsu);
    const transactionNsu = textOrNull(nested.transaction_nsu);
    const webhookSlug = textOrNull(nested.slug) ?? textOrNull(nested.invoice_slug);
    if (!orderNsu || !transactionNsu) {
      return jsonResponse({ error: 'Missing transaction identifiers' }, 400);
    }

    const handle = getEnv('INFINITEPAY_HANDLE');
    const apiKey = getEnv('INFINITEPAY_API_KEY');
    if (!isNonEmptyString(handle) || !isNonEmptyString(apiKey)) {
      return jsonResponse({ error: 'Payment verification is not configured' }, 503);
    }

    try {
      const supabase = createPrivilegedClient();
      const { data: order, error: orderError } = await supabase
        .from('payment_orders')
        .select('order_nsu, user_id, plan_type, amount_cents, status, slug')
        .eq('order_nsu', orderNsu)
        .maybeSingle();
      if (orderError) throw orderError;
      if (!order) return jsonResponse({ error: 'Payment order not found' }, 404);
      if (order.status === 'paid') {
        return jsonResponse({ received: true, idempotent: true }, 200);
      }
      if (order.status !== 'pending') {
        return jsonResponse({ error: 'Payment order is not pending' }, 409);
      }

      const slug = webhookSlug ?? textOrNull(order.slug);
      if (!slug) return jsonResponse({ error: 'Missing invoice identifier' }, 400);

      let checkResponse;
      try {
        checkResponse = await fetchImpl(INFINITEPAY_PAYMENT_CHECK_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Api-Key': apiKey,
          },
          body: JSON.stringify({
            handle: handle.trim(),
            order_nsu: orderNsu,
            transaction_nsu: transactionNsu,
            slug,
          }),
        });
      } catch (error) {
        logError('InfinitePay payment_check request failed', error);
        return jsonResponse({ error: 'Payment verification temporarily unavailable' }, 503);
      }
      if (!checkResponse.ok) {
        return jsonResponse({ error: 'Payment verification temporarily unavailable' }, 503);
      }

      let paymentCheck;
      try {
        paymentCheck = await checkResponse.json();
      } catch {
        return jsonResponse({ error: 'Invalid payment verification response' }, 503);
      }
      if (!isConfirmedPayment(paymentCheck, order.amount_cents)) {
        return jsonResponse({ error: 'Payment not confirmed for the expected amount' }, 409);
      }

      const { data: fulfillment, error: fulfillmentError } = await supabase.rpc(
        'fulfill_infinitepay_payment',
        {
          p_order_nsu: orderNsu,
          p_transaction_nsu: transactionNsu,
          p_slug: slug,
          p_capture_method:
            textOrNull(paymentCheck.capture_method) ?? textOrNull(nested.capture_method),
          p_receipt_url: textOrNull(nested.receipt_url),
          p_amount_cents: paymentCheck.amount,
        },
      );
      if (fulfillmentError) throw fulfillmentError;
      return jsonResponse({
        received: true,
        fulfilled: true,
        idempotent: fulfillment?.already_processed === true,
      });
    } catch (error) {
      logError('InfinitePay webhook processing failed', error);
      return jsonResponse({ error: 'Payment notification could not be processed' }, 500);
    }
  };
}
