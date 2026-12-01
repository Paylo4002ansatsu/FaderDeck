import {
  authenticateAndCreatePrivilegedClient,
  ensureCustomer,
  errorResponse,
  jsonResponse,
} from '../_shared/auth.ts';

Deno.serve(async (request: Request): Promise<Response> => {
  try {
    const { user, supabase } = await authenticateAndCreatePrivilegedClient(request);
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed.' }, 405);
    }
    const customer = await ensureCustomer(supabase, user);
    const now = new Date();
    const serverTime = now.toISOString();
    const { data: trial, error: lookupError } = await supabase
      .from('trials')
      .select('id, customer_id, starts_at, ends_at, status')
      .eq('customer_id', customer.id)
      .maybeSingle();

    if (lookupError) {
      throw lookupError;
    }
    if (!trial) {
      return jsonResponse({
        active: false,
        expired: false,
        server_time: serverTime,
        trial: null,
      });
    }

    const expired = now.getTime() >= Date.parse(trial.ends_at);
    let currentTrial = trial;

    if (expired && (trial.status === 'active' || trial.status === 'pending')) {
      const { data: updatedTrial, error: updateError } = await supabase
        .from('trials')
        .update({ status: 'expired' })
        .eq('id', trial.id)
        .eq('status', trial.status)
        .eq('ends_at', trial.ends_at)
        .select('id, customer_id, starts_at, ends_at, status')
        .maybeSingle();

      if (updateError) {
        throw updateError;
      }
      if (updatedTrial) {
        currentTrial = updatedTrial;
      } else {
        const { data: latestTrial, error: latestError } = await supabase
          .from('trials')
          .select('id, customer_id, starts_at, ends_at, status')
          .eq('id', trial.id)
          .single();
        if (latestError) throw latestError;
        currentTrial = latestTrial;
      }
    }

    return jsonResponse({
      active: currentTrial.status === 'active' && now.getTime() < Date.parse(currentTrial.ends_at),
      expired:
        currentTrial.status !== 'cancelled' && now.getTime() >= Date.parse(currentTrial.ends_at),
      server_time: serverTime,
      trial: currentTrial,
    });
  } catch (error) {
    return errorResponse(error);
  }
});
