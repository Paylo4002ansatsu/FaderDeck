import { createPrivilegedClient } from '../_shared/auth.ts';
import { createInfinitePayWebhookHandler } from '../_shared/infinitepay-webhook-handler.mjs';
import { addWebCors } from '../_shared/web-origin.mjs';

const handler = createInfinitePayWebhookHandler({
  createPrivilegedClient,
  getEnv: (name: string) => Deno.env.get(name),
});

Deno.serve(async (request: Request) => {
  const response =
    request.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await handler(request);
  return addWebCors(response, request, Deno.env.get('FADERDECK_WEB_URL')?.trim());
});
