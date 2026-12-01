import {
  authenticateAndCreatePrivilegedClient,
  ensureCustomer,
  errorResponse,
  HttpError,
  jsonResponse,
  readJsonObject,
} from '../_shared/auth.ts';
import { CheckoutServiceError, getPlan } from '../_shared/infinitepay.mjs';
import { assertCheckoutEligible, createCheckoutOrder } from '../_shared/checkout-service.mjs';
import { createInfinitePayWebhookHandler } from '../_shared/infinitepay-webhook-handler.mjs';
import { reconcilePayment } from '../_shared/reconcile-payment.mjs';
import { requireConfirmedEmail } from '../_shared/request-security.mjs';
import { addWebCors, allowedWebOrigins, SITE_ORIGIN } from '../_shared/web-origin.mjs';

const DEVELOPMENT_WEB_ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);
function addCors(response: Response, request: Request): Response {
  return addWebCors(response, request, Deno.env.get('FADERDECK_WEB_URL')?.trim());
}

function createRedirectUrl(value: unknown, orderNsu: string): string {
  if (value !== undefined && typeof value !== 'string') {
    throw new HttpError(400, 'A URL de retorno é inválida.');
  }
  let target: URL;
  try {
    target = new URL(value === undefined ? `${SITE_ORIGIN}/` : value);
  } catch {
    throw new HttpError(400, 'A URL de retorno é inválida.');
  }
  const productionTarget =
    target.protocol === 'https:' &&
    allowedWebOrigins(Deno.env.get('FADERDECK_WEB_URL')?.trim()).has(target.origin);
  const developmentTarget =
    DEVELOPMENT_WEB_ORIGINS.has(target.origin) && target.protocol === 'http:';
  if (!productionTarget && !developmentTarget) {
    throw new HttpError(400, 'A URL de retorno não é permitida.');
  }
  if (productionTarget) {
    const canonical = new URL(SITE_ORIGIN);
    canonical.pathname = target.pathname;
    canonical.search = target.search;
    target = canonical;
  }
  target.searchParams.set('payment', 'complete');
  target.searchParams.set('order_nsu', orderNsu);
  return target.toString();
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return addCors(new Response(null, { status: 204 }), request);
  if (request.method !== 'POST') {
    return addCors(jsonResponse({ error: 'Method not allowed' }, 405), request);
  }

  try {
    const { user, supabase } = await authenticateAndCreatePrivilegedClient(request);
    const confirmationError = requireConfirmedEmail(user);
    if (confirmationError) return addCors(confirmationError, request);
    const body = await readJsonObject(request);
    if (body.action === 'reconcile') {
      const webhookHandler = createInfinitePayWebhookHandler({
        createPrivilegedClient: () => supabase,
        getEnv: (name: string) => Deno.env.get(name),
      });
      const result = await reconcilePayment({ supabase, user, body, webhookHandler });
      return addCors(jsonResponse(result), request);
    }
    if (body.action !== undefined && body.action !== 'create') {
      throw new HttpError(400, 'Ação inválida.');
    }
    const planType = body.plan_type;
    if (typeof planType !== 'string' || !getPlan(planType)) {
      throw new HttpError(400, 'Escolha um plano Solo ou Multi.');
    }

    const apiKey = Deno.env.get('INFINITEPAY_API_KEY')?.trim();
    const handle = Deno.env.get('INFINITEPAY_HANDLE')?.trim();
    if (!apiKey || !handle) {
      throw new HttpError(503, 'O checkout está temporariamente indisponível.');
    }

    const orderNsu = `FD-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const redirectUrl = createRedirectUrl(body.redirect_url, orderNsu);
    const customer = await ensureCustomer(supabase, user);
    await assertCheckoutEligible({ supabase, customerId: customer.id, planType });
    const supabaseUrl = Deno.env.get('SUPABASE_URL')?.replace(/\/+$/, '');
    if (!supabaseUrl) throw new HttpError(503, 'O checkout está temporariamente indisponível.');

    const result = await createCheckoutOrder({
      supabase,
      user,
      customer,
      planType,
      handle,
      apiKey,
      webhookUrl: `${supabaseUrl}/functions/v1/infinitepay-webhook`,
      redirectUrl,
      orderNsuFactory: () => orderNsu,
    });
    return addCors(jsonResponse(result), request);
  } catch (error) {
    if (error instanceof CheckoutServiceError) {
      return addCors(
        jsonResponse({ error: error.code, message: error.message }, error.status),
        request,
      );
    }
    return addCors(errorResponse(error), request);
  }
});
