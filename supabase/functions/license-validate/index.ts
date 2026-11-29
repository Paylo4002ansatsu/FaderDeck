import {
  authenticateAndCreatePrivilegedClient,
  ensureCustomer,
  errorResponse,
  HttpError,
  jsonResponse,
  readJsonObject,
} from '../_shared/auth.ts';

Deno.serve(async (request: Request): Promise<Response> => {
  try {
    const { user, supabase } = await authenticateAndCreatePrivilegedClient(request);
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed.' }, 405);
    }
    const body = await readJsonObject(request);
    const machineId = typeof body.device_hash === 'string' ? body.device_hash.trim() : '';
    const label = typeof body.device_label === 'string' ? body.device_label.trim() : null;
    if (!/^[0-9a-f]{64}$/.test(machineId)) {
      throw new HttpError(400, 'device_hash must be a SHA-256 hash.');
    }
    if (body.device_label !== undefined && (!label || label.length > 255)) {
      throw new HttpError(400, 'device_label must contain between 1 and 255 characters.');
    }
    if (body.reactivate !== undefined && typeof body.reactivate !== 'boolean') {
      throw new HttpError(400, 'reactivate must be a boolean.');
    }

    const customer = await ensureCustomer(supabase, user);
    const { data, error } = await supabase.rpc('validate_device_entitlement', {
      p_customer_id: customer.id,
      p_machine_id: machineId,
      p_device_label: label,
      p_reactivate: body.reactivate === true,
    });
    if (error) throw error;
    if (data?.allowed === true) {
      if (body.offline_grace_hours === 360) {
        const hours = data.kind === 'license' ? 360 : 24;
        data.offline_grace_until = new Date(
          Date.parse(data.server_time) + hours * 60 * 60 * 1000,
        ).toISOString();
      } else if (body.offline_grace_hours !== 72) {
        data.offline_grace_until = new Date(
          Date.parse(data.server_time) + 24 * 60 * 60 * 1000,
        ).toISOString();
      }
    }
    return jsonResponse(data);
  } catch (error) {
    return errorResponse(error);
  }
});
