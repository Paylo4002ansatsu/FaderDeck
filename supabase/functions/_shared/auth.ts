import {
  createClient,
  type SupabaseClient,
  type User,
} from 'https://esm.sh/@supabase/supabase-js@2';
import { authorizeClientRequest } from './request-security.mjs';

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly responseBody?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Content-Type': 'application/json',
    },
  });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return jsonResponse(error.responseBody ?? { error: error.message }, error.status);
  }

  console.error('Edge Function failed', error);
  return jsonResponse({ error: 'Internal server error' }, 500);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }

  if (!isJsonObject(body)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }

  return body;
}

async function getMinimumSupportedVersion(): Promise<string> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const publicKey = Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? Deno.env.get('SUPABASE_ANON_KEY');

  if (!supabaseUrl || !publicKey) {
    throw new Error('SUPABASE_URL and a publishable/anon key must be configured.');
  }

  const configClient = createClient(supabaseUrl, publicKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
  const { data, error } = await configClient
    .from('app_config')
    .select('value')
    .eq('key', 'min_supported_version')
    .maybeSingle();
  if (error) throw error;
  if (typeof data?.value !== 'string') {
    throw new Error('min_supported_version is not configured in public.app_config.');
  }
  return data.value;
}

export async function authenticateRequest(request: Request, minVersion: string): Promise<User> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const publicKey = Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? Deno.env.get('SUPABASE_ANON_KEY');
  if (!supabaseUrl || !publicKey) {
    throw new Error('SUPABASE_URL and a publishable/anon key must be configured.');
  }

  const result = await authorizeClientRequest(request, {
    minVersion,
    verifyJwt: async (token: string): Promise<User | null> => {
      const supabase = createClient(supabaseUrl, publicKey, {
        auth: {
          autoRefreshToken: false,
          detectSessionInUrl: false,
          persistSession: false,
        },
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      const { data, error } = await supabase.auth.getUser(token);
      return error || !data.user ? null : data.user;
    },
  });

  if (result.response) {
    const body = await result.response.json();
    const message =
      typeof body.message === 'string'
        ? body.message
        : typeof body.error === 'string'
          ? body.error
          : 'Request rejected.';
    throw new HttpError(result.response.status, message, body);
  }

  return result.user;
}

export function createPrivilegedClient(): SupabaseClient {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const secretKey =
    Deno.env.get('SUPABASE_SECRET_KEY') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !secretKey) {
    throw new Error('SUPABASE_URL and a server-only Supabase secret key must be configured.');
  }

  return createClient(supabaseUrl, secretKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}

export async function authenticateAndCreatePrivilegedClient(
  request: Request,
): Promise<{ user: User; supabase: SupabaseClient }> {
  const minVersion = await getMinimumSupportedVersion();
  const user = await authenticateRequest(request, minVersion);
  return { user, supabase: createPrivilegedClient() };
}

export async function ensureCustomer(
  supabase: SupabaseClient,
  user: User,
): Promise<{ id: string; auth_user_id: string; email: string }> {
  const email = user.email?.trim().toLowerCase();

  if (!email) {
    throw new HttpError(400, 'The authenticated user must have an email address.');
  }

  const { data: linkedCustomer, error: linkedLookupError } = await supabase
    .from('customers')
    .select('id, auth_user_id, email')
    .eq('auth_user_id', user.id)
    .maybeSingle();

  if (linkedLookupError) {
    throw linkedLookupError;
  }

  if (linkedCustomer) {
    if (linkedCustomer.email === email) {
      return linkedCustomer;
    }

    const { data, error } = await supabase
      .from('customers')
      .update({ email })
      .eq('id', linkedCustomer.id)
      .select('id, auth_user_id, email')
      .single();

    if (error) {
      if (error.code === '23505') {
        throw new HttpError(409, 'This email address is linked to another customer.');
      }
      throw error;
    }

    return data;
  }

  const { data: emailCustomer, error: emailLookupError } = await supabase
    .from('customers')
    .select('id, auth_user_id, email')
    .eq('email', email)
    .maybeSingle();

  if (emailLookupError) {
    throw emailLookupError;
  }

  if (emailCustomer) {
    if (emailCustomer.auth_user_id && emailCustomer.auth_user_id !== user.id) {
      throw new HttpError(409, 'This email address is linked to another customer.');
    }

    if (emailCustomer.auth_user_id === user.id) {
      return emailCustomer;
    }

    const { data, error } = await supabase
      .from('customers')
      .update({ auth_user_id: user.id, email })
      .eq('id', emailCustomer.id)
      .is('auth_user_id', null)
      .select('id, auth_user_id, email')
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (data) {
      return data;
    }

    const { data: concurrentCustomer, error: concurrentLookupError } = await supabase
      .from('customers')
      .select('id, auth_user_id, email')
      .eq('auth_user_id', user.id)
      .maybeSingle();

    if (concurrentLookupError) {
      throw concurrentLookupError;
    }
    if (concurrentCustomer) {
      return concurrentCustomer;
    }
    throw new HttpError(409, 'The customer record could not be linked to this user.');
  }

  const { data, error } = await supabase
    .from('customers')
    .insert({ auth_user_id: user.id, email })
    .select('id, auth_user_id, email')
    .single();

  if (!error) {
    return data;
  }

  if (error.code === '23505') {
    const { data: concurrentCustomer, error: concurrentLookupError } = await supabase
      .from('customers')
      .select('id, auth_user_id, email')
      .eq('auth_user_id', user.id)
      .maybeSingle();

    if (concurrentLookupError) {
      throw concurrentLookupError;
    }
    if (concurrentCustomer) {
      return concurrentCustomer;
    }
    throw new HttpError(409, 'This email address is linked to another customer.');
  }

  throw error;
}
