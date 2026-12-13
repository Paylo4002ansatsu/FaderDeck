import {
  authenticateAndCreatePrivilegedClient,
  ensureCustomer,
  errorResponse,
  HttpError,
  jsonResponse,
  readJsonObject,
} from '../_shared/auth.ts';
import { signEntitlement } from '../_shared/entitlement-signature.mjs';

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
    if (
      body.nonce !== undefined &&
      (typeof body.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(body.nonce))
    ) {
      throw new HttpError(400, 'nonce must be a 128-bit hexadecimal value.');
    }
    if (
      body.replace_machine_id !== undefined &&
      (typeof body.replace_machine_id !== 'string' ||
        !/^[0-9a-f]{64}$/.test(body.replace_machine_id) ||
        body.confirm_transfer !== true)
    ) {
      throw new HttpError(400, 'A valid device and explicit transfer confirmation are required.');
    }

    const customer = await ensureCustomer(supabase, user);
    const { data, error } = body.replace_machine_id
      ? await supabase.rpc('transfer_license_device', {
          p_customer_id: customer.id,
          p_old_machine_id: body.replace_machine_id,
          p_machine_id: machineId,
          p_device_label: label,
        })
      : await supabase.rpc('validate_device_entitlement', {
          p_customer_id: customer.id,
          p_machine_id: machineId,
          p_device_label: label,
          p_reactivate: body.reactivate === true,
        });
    if (error) throw error;
    if (data?.allowed === true) {
      const hours = data.kind === 'license' ? 168 : 24;
      data.offline_grace_until = new Date(
        Date.parse(data.server_time) + hours * 60 * 60 * 1000,
      ).toISOString();
    }
    if (typeof body.nonce === 'string') {
      let licenseId = null;
      if (data?.allowed === true && data.kind === 'license') {
        const { data: license, error: licenseError } = await supabase
          .from('licenses')
          .select('id')
          .eq('customer_id', customer.id)
          .eq('status', 'active')
          .lte('valid_from', data.server_time)
          .or(`valid_until.is.null,valid_until.gt.${data.server_time}`)
          .order('valid_from', { ascending: false })
          .order('id', { ascending: true })
          .limit(1)
          .maybeSingle();
        if (licenseError) throw licenseError;
        if (!license?.id) throw new Error('Active license not found after validation.');
        licenseId = license.id;
      }
      const payload = {
        ...data,
        issued_at: data.server_time,
        license_id: licenseId,
        device_id: machineId,
        user_id: user.id,
        nonce: body.nonce,
      };
      const signed = await signEntitlement(
        payload,
        Deno.env.get('FADERDECK_ENTITLEMENT_PRIVATE_KEY'),
      );
      return jsonResponse({ signed_entitlement: signed });
    }
    return jsonResponse(data);
  } catch (error) {
    return errorResponse(error);
  }
});
