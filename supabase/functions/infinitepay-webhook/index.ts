import { createPrivilegedClient } from '../_shared/auth.ts';
import { createInfinitePayWebhookHandler } from '../_shared/infinitepay-webhook-handler.mjs';

Deno.serve(
  createInfinitePayWebhookHandler({
    createPrivilegedClient,
    getEnv: (name: string) => Deno.env.get(name),
  }),
);
