import { CheckoutServiceError } from './infinitepay.mjs';

export async function reconcilePayment({ supabase, user, body, webhookHandler }) {
  const fields = ['order_nsu', 'transaction_nsu', 'slug'];
  for (const field of fields) {
    if (body[field] !== undefined && (typeof body[field] !== 'string' || !body[field].trim())) {
      throw new CheckoutServiceError(
        'Identificadores de pagamento inválidos.',
        400,
        'INVALID_PAYMENT',
      );
    }
  }

  let query = supabase
    .from('payment_orders')
    .select('order_nsu, status, transaction_nsu, slug')
    .eq('user_id', user.id);
  if (body.order_nsu) {
    query = query.eq('order_nsu', body.order_nsu.trim());
  } else {
    query = query.eq('status', 'pending').order('created_at', { ascending: false }).limit(1);
  }
  const { data: order, error } = await query.maybeSingle();
  if (error) throw error;
  if (!order)
    throw new CheckoutServiceError(
      'Nenhum pedido pendente encontrado nesta conta.',
      404,
      'ORDER_NOT_FOUND',
    );
  if (order.status === 'paid') return { paid: true, order_nsu: order.order_nsu };
  if (order.status !== 'pending') {
    throw new CheckoutServiceError('Este pedido não está pendente.', 409, 'ORDER_NOT_PENDING');
  }

  const transactionNsu = body.transaction_nsu?.trim() || order.transaction_nsu;
  const slug = body.slug?.trim() || order.slug;
  if (!transactionNsu || !slug) {
    throw new CheckoutServiceError(
      'Para verificar o pagamento, volte pelo botão Continuar no checkout da InfinitePay. Se o problema persistir, entre em contato com o suporte.',
      409,
      'PAYMENT_DETAILS_REQUIRED',
    );
  }

  const response = await webhookHandler(
    new Request('https://localhost/infinitepay-webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        order_nsu: order.order_nsu,
        transaction_nsu: transactionNsu,
        slug,
      }),
    }),
  );
  if (!response.ok) {
    const message =
      response.status === 409
        ? 'Pagamento ainda não confirmado. Aguarde e tente novamente.'
        : 'Não foi possível verificar o pagamento. Tente novamente.';
    throw new CheckoutServiceError(message, response.status, 'PAYMENT_VERIFICATION_FAILED');
  }
  return { paid: true, order_nsu: order.order_nsu };
}
