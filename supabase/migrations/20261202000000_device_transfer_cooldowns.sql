ALTER TABLE public.licenses ADD COLUMN device_transferred_at timestamptz;
ALTER TABLE public.license_devices ADD COLUMN transferred_at timestamptz;

-- A Solo license with a previously removed device must not gain a free new slot.
INSERT INTO public.license_devices (user_id, machine_id, device_name, last_seen_at, created_at)
SELECT c.auth_user_id, d.device_hash, d.device_label,
  COALESCE(d.last_seen_at, d.activated_at), d.activated_at
FROM public.customers AS c
JOIN LATERAL (
  SELECT l.* FROM public.licenses AS l
  WHERE l.customer_id = c.id AND l.status = 'active'
    AND l.valid_from <= pg_catalog.now()
    AND (l.valid_until IS NULL OR l.valid_until > pg_catalog.now())
  ORDER BY l.valid_from DESC, l.id LIMIT 1
) AS l ON l.plan_code = 'solo_30'
JOIN LATERAL (
  SELECT d.* FROM public.devices AS d
  JOIN public.licenses AS previous_license ON previous_license.id = d.license_id
  WHERE previous_license.customer_id = c.id AND d.revoked_at IS NOT NULL
    AND d.device_hash ~ '^[0-9a-f]{64}$'
  ORDER BY d.revoked_at DESC, d.id LIMIT 1
) AS d ON true
WHERE c.auth_user_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.license_devices AS ld WHERE ld.user_id = c.auth_user_id)
  AND NOT EXISTS (
    SELECT 1 FROM public.devices AS active_device
    WHERE active_device.license_id = l.id AND active_device.revoked_at IS NULL
  )
ON CONFLICT (user_id, machine_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.remove_license_device(p_customer_id uuid, p_machine_id text)
RETURNS boolean
LANGUAGE sql
SET search_path = ''
AS $function$
  SELECT false;
$function$;

CREATE OR REPLACE FUNCTION public.validate_device_entitlement(
  p_customer_id uuid, p_machine_id text, p_device_label text, p_reactivate boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_result jsonb;
  v_user_id uuid;
  v_license public.licenses%ROWTYPE;
  v_devices jsonb;
  v_available timestamptz;
BEGIN
  IF p_machine_id IS NULL OR p_machine_id !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid machine identifier';
  END IF;
  SELECT auth_user_id INTO v_user_id FROM public.customers
    WHERE id = p_customer_id FOR UPDATE;
  IF NOT FOUND OR v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated customer not found';
  END IF;
  SELECT * INTO v_license FROM public.licenses
    WHERE customer_id = p_customer_id AND status = 'active'
      AND valid_from <= pg_catalog.now()
      AND (valid_until IS NULL OR valid_until > pg_catalog.now())
    ORDER BY valid_from DESC, id LIMIT 1 FOR UPDATE;
  IF v_license.id IS NULL THEN
    RETURN public.validate_account_trial(p_customer_id, p_machine_id);
  END IF;

  IF NOT COALESCE(p_reactivate, false)
    AND NOT EXISTS (SELECT 1 FROM public.license_devices
      WHERE user_id = v_user_id AND machine_id = p_machine_id)
    AND EXISTS (SELECT 1 FROM public.devices AS d
      JOIN public.licenses AS l ON l.id = d.license_id
      WHERE l.customer_id = p_customer_id AND d.device_hash = p_machine_id
        AND d.revoked_at IS NOT NULL)
    AND (SELECT count(*) FROM public.license_devices WHERE user_id = v_user_id) < v_license.max_devices
  THEN
    v_result := pg_catalog.jsonb_build_object(
      'allowed', false, 'kind', 'license', 'expires_at', v_license.valid_until,
      'server_time', pg_catalog.now(), 'offline_grace_until', NULL,
      'plan_code', v_license.plan_code, 'max_devices', v_license.max_devices,
      'code', 'DEVICE_REACTIVATION_REQUIRED',
      'message', 'Este computador foi removido. Reative-o para voltar a usá-lo.');
  ELSE
    v_result := public.validate_device_entitlement_original(p_customer_id, p_machine_id, p_device_label);
  END IF;

  IF v_result->>'code' = 'DEVICE_LIMIT_REACHED' THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'machineId', machine_id, 'name', device_name, 'last_seen_at', last_seen_at,
      'transfer_available_at', CASE WHEN v_license.plan_code = 'solo_30'
        THEN v_license.device_transferred_at + interval '90 days'
        ELSE transferred_at + interval '30 days' END
    ) ORDER BY created_at), '[]'::jsonb) INTO v_devices
    FROM public.license_devices WHERE user_id = v_user_id;
    v_available := v_license.device_transferred_at + interval '90 days';
    v_result := v_result || pg_catalog.jsonb_build_object(
      'devices', v_devices, 'transfer_available_at', v_available,
      'message', CASE WHEN v_license.plan_code = 'solo_30'
        THEN 'O Plano Solo está vinculado a outro computador. Faça upgrade ou solicite uma transferência.'
        ELSE 'Os dois computadores do Plano Multi estão ocupados. Escolha um slot disponível para substituição.' END);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.transfer_license_device(
  p_customer_id uuid, p_old_machine_id text, p_machine_id text, p_device_label text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_user_id uuid;
  v_license public.licenses%ROWTYPE;
  v_slot public.license_devices%ROWTYPE;
  v_result jsonb;
  v_available timestamptz;
BEGIN
  IF p_old_machine_id IS NULL OR p_old_machine_id !~ '^[0-9a-f]{64}$'
    OR p_machine_id IS NULL OR p_machine_id !~ '^[0-9a-f]{64}$'
    OR p_old_machine_id = p_machine_id THEN
    RAISE EXCEPTION 'Invalid machine identifier';
  END IF;
  SELECT auth_user_id INTO v_user_id FROM public.customers
    WHERE id = p_customer_id FOR UPDATE;
  IF NOT FOUND OR v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated customer not found';
  END IF;
  SELECT * INTO v_license FROM public.licenses
    WHERE customer_id = p_customer_id AND status = 'active'
      AND valid_from <= v_now AND (valid_until IS NULL OR valid_until > v_now)
    ORDER BY valid_from DESC, id LIMIT 1 FOR UPDATE;
  IF v_license.id IS NULL THEN
    RAISE EXCEPTION 'Active license not found';
  END IF;
  v_result := public.validate_device_entitlement(p_customer_id, p_machine_id, p_device_label, true);
  IF v_result->>'code' IS DISTINCT FROM 'DEVICE_LIMIT_REACHED' THEN
    RETURN v_result;
  END IF;
  SELECT * INTO v_slot FROM public.license_devices
    WHERE user_id = v_user_id AND machine_id = p_old_machine_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN v_result || pg_catalog.jsonb_build_object('message', 'O dispositivo selecionado não está mais ativo.');
  END IF;
  v_available := CASE WHEN v_license.plan_code = 'solo_30'
    THEN v_license.device_transferred_at + interval '90 days'
    ELSE v_slot.transferred_at + interval '30 days' END;
  IF v_available > v_now THEN
    RETURN v_result || pg_catalog.jsonb_build_object(
      'code', 'DEVICE_LIMIT_REACHED', 'transfer_available_at', v_available);
  END IF;

  UPDATE public.license_devices SET machine_id = p_machine_id, device_name = p_device_label,
    last_seen_at = v_now, transferred_at = v_now WHERE id = v_slot.id;
  UPDATE public.devices AS d SET revoked_at = v_now FROM public.licenses AS l
    WHERE d.license_id = l.id AND l.customer_id = p_customer_id
      AND d.device_hash = p_old_machine_id AND d.revoked_at IS NULL;
  INSERT INTO public.devices (license_id, device_hash, device_label, activated_at, last_seen_at, revoked_at)
    VALUES (v_license.id, p_machine_id, p_device_label, v_now, v_now, NULL)
    ON CONFLICT (license_id, device_hash) DO UPDATE SET
      device_label = EXCLUDED.device_label, activated_at = v_now, last_seen_at = v_now, revoked_at = NULL;
  IF v_license.plan_code = 'solo_30' THEN
    UPDATE public.licenses SET device_transferred_at = v_now WHERE id = v_license.id;
  END IF;
  RETURN public.validate_device_entitlement(p_customer_id, p_machine_id, p_device_label, true);
END;
$function$;

REVOKE ALL ON FUNCTION public.transfer_license_device(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transfer_license_device(uuid, text, text, text) TO service_role;
