import {
  authenticateAndCreatePrivilegedClient,
  ensureCustomer,
  errorResponse,
  HttpError,
  jsonResponse,
  readJsonObject,
} from '../_shared/auth.ts';
import {
  CheckoutServiceError,
  getPlan,
} from '../_shared/infinitepay.mjs';
import { createCheckoutOrder } from '../_shared/checkout-service.mjs';

const PRODUCTION_WEB_ORIGIN = 'https://fader-deck.vercel.app';
const DEVELOPMENT_WEB_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);
const CORS_HEADERS = {
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type, x-app-version',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

function allowedWebOrigin() {
  const configured = Deno.env.get('FADERDECK_WEB_URL')?.trim();
  if (!configured) return PRODUCTION_WEB_ORIGIN;
  try {
    const url = new URL(configured);
    if (url.protocol !== 'https:') return PRODUCTION_WEB_ORIGIN;
    return url.origin;
  } catch {
    return PRODUCTION_WEB_ORIGIN;
  }
}

function addCors(response: Response, request: Request): Response {
  const headers = new Headers(response.headers);
  headers.set('Vary', 'Origin');
  const origin = request.headers.get('Origin');
  const allowedOrigin = allowedWebOrigin();
  if (origin && (origin === allowedOrigin || DEVELOPMENT_WEB_ORIGINS.has(origin))) {
    headers.set('Access-Control-Allow-Origin', origin);
    for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function createRedirectUrl(value: unknown, orderNsu: string): string {
  const baseOrigin = allowedWebOrigin();
  if (value !== undefined && typeof value !== 'string') {
    throw new HttpError(400, 'A URL de retorno é inválida.');
  }
  let target: URL;
  try {
    target = new URL(value === undefined ? `${baseOrigin}/` : value);
  } catch {
    throw new HttpError(400, 'A URL de retorno é inválida.');
  }
  const productionTarget = target.origin === baseOrigin && target.protocol === 'https:';
  const developmentTarget =
    DEVELOPMENT_WEB_ORIGINS.has(target.origin) && target.protocol === 'http:';
  if (!productionTarget && !developmentTarget) {
    throw new HttpError(400, 'A URL de retorno não é permitida.');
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
    const body = await readJsonObject(request);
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
      return addCors(jsonResponse({ error: error.message, code: error.code }, error.status), request);
    }
    return addCors(errorResponse(error), request);
  }
});
