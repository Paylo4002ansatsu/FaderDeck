import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  createPrivilegedClient,
  errorResponse,
  HttpError,
  jsonResponse,
} from '../_shared/auth.ts';
import { addWebCors } from '../_shared/web-origin.mjs';

function addCors(response: Response, request: Request): Response {
  return addWebCors(response, request, Deno.env.get('FADERDECK_WEB_URL')?.trim());
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === 'OPTIONS') {
    return addCors(new Response(null, { status: 204 }), request);
  }
  if (request.method !== 'POST') {
    return addCors(jsonResponse({ error: 'Method not allowed.' }, 405), request);
  }

  try {
    const authorization = request.headers.get('Authorization');
    const tokenMatch = authorization?.match(/^Bearer\s+(\S+)$/i);
    if (!tokenMatch) throw new HttpError(401, 'A valid Bearer token is required.');

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const publicKey =
      Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? Deno.env.get('SUPABASE_ANON_KEY');
    if (!supabaseUrl || !publicKey) {
      throw new Error('SUPABASE_URL and a publishable/anon key must be configured.');
    }

    const authClient = createClient(supabaseUrl, publicKey, {
      auth: {
        autoRefreshToken: false,
        detectSessionInUrl: false,
        persistSession: false,
      },
    });
    const { data, error } = await authClient.auth.getUser(tokenMatch[1]);
    if (error || !data.user) throw new HttpError(401, 'The Bearer token is invalid or expired.');

    const supabase = createPrivilegedClient();
    const { error: anonymizeError } = await supabase.rpc('anonymize_account_data', {
      p_user_id: data.user.id,
    });
    if (anonymizeError) throw anonymizeError;

    const { error: deleteError } = await supabase.auth.admin.deleteUser(data.user.id);
    if (deleteError) throw deleteError;

    return addCors(jsonResponse({ deleted: true }), request);
  } catch (error) {
    return addCors(errorResponse(error), request);
  }
});
