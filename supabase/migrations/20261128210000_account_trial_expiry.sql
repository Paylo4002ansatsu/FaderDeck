CREATE INDEX device_trials_first_user_expiry_idx
  ON public.device_trials (first_user_id, trial_expires_at)
  WHERE first_user_id IS NOT NULL;
CREATE INDEX device_trials_first_email_expiry_idx
  ON public.device_trials (pg_catalog.lower(first_email), trial_expires_at)
  WHERE first_email IS NOT NULL;

CREATE FUNCTION public.validate_account_trial(
  p_customer_id uuid, p_machine_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_user_id uuid;
  v_email text;
  v_trial public.trials%ROWTYPE;
  v_device public.device_trials%ROWTYPE;
  v_history public.device_trials%ROWTYPE;
  v_started_at timestamptz;
  v_expires_at timestamptz;
  v_allowed boolean;
BEGIN
  IF p_machine_id IS NULL OR p_machine_id !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid machine identifier';
  END IF;

  SELECT auth_user_id, email INTO v_user_id, v_email
    FROM public.customers WHERE id = p_customer_id FOR UPDATE;
  IF NOT FOUND OR v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated customer not found';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_machine_id, 0));
  SELECT * INTO v_trial FROM public.trials WHERE customer_id = p_customer_id FOR UPDATE;
  SELECT * INTO v_device FROM public.device_trials WHERE machine_id = p_machine_id;
  SELECT * INTO v_history FROM public.device_trials
    WHERE first_user_id = v_user_id OR pg_catalog.lower(first_email) = pg_catalog.lower(v_email)
    ORDER BY trial_expires_at, machine_id LIMIT 1;

  IF v_trial.id IS NULL THEN
    IF v_device.machine_id IS NOT NULL AND
      (v_history.machine_id IS NULL OR v_device.trial_expires_at <= v_history.trial_expires_at)
    THEN
      v_started_at := v_device.trial_started_at;
      v_expires_at := v_device.trial_expires_at;
    ELSIF v_history.machine_id IS NOT NULL THEN
      v_started_at := v_history.trial_started_at;
      v_expires_at := v_history.trial_expires_at;
    ELSE
      v_started_at := v_now;
      v_expires_at := v_now + interval '7 days';
    END IF;
    INSERT INTO public.trials (customer_id, starts_at, ends_at, status, device_trial_bound)
      VALUES (p_customer_id, v_started_at, v_expires_at,
        CASE WHEN v_expires_at > v_now THEN 'active' ELSE 'expired' END, true)
      RETURNING * INTO v_trial;
  END IF;

  v_started_at := v_trial.starts_at;
  v_expires_at := v_trial.ends_at;
  IF v_history.machine_id IS NOT NULL THEN
    v_started_at := LEAST(v_started_at, v_history.trial_started_at);
    v_expires_at := LEAST(v_expires_at, v_history.trial_expires_at);
  END IF;

  IF v_device.machine_id IS NULL THEN
    INSERT INTO public.device_trials
      (machine_id, first_user_id, first_email, trial_started_at, trial_expires_at)
      VALUES (p_machine_id, v_user_id, v_email, v_started_at, v_expires_at)
      RETURNING * INTO v_device;
  END IF;
  v_expires_at := LEAST(v_expires_at, v_device.trial_expires_at);

  IF NOT v_trial.device_trial_bound THEN
    UPDATE public.trials SET device_trial_bound = true, legacy_machine_id = p_machine_id
      WHERE id = v_trial.id;
  END IF;

  v_allowed := v_trial.status = 'active' AND v_device.enabled AND v_expires_at > v_now;
  RETURN pg_catalog.jsonb_build_object(
    'allowed', v_allowed, 'kind', 'trial', 'expires_at', v_expires_at,
    'server_time', v_now, 'offline_grace_until',
      CASE WHEN v_allowed THEN v_now + interval '72 hours' ELSE NULL END,
    'plan_code', 'trial', 'devices', '[]'::jsonb,
    'code', CASE WHEN v_allowed THEN NULL
      WHEN v_expires_at <= v_now OR v_trial.status = 'expired' THEN 'TRIAL_EXPIRED'
      ELSE 'TRIAL_UNAVAILABLE' END,
    'message', CASE WHEN v_allowed THEN NULL ELSE
      'O teste gratuito desta conta ou computador expirou. Escolha um plano para continuar.' END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_account_trial(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_account_trial(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.validate_device_entitlement(
  p_customer_id uuid, p_machine_id text, p_device_label text, p_reactivate boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_user_id uuid;
  v_license public.licenses%ROWTYPE;
  v_count integer;
  v_devices jsonb;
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
      AND valid_from <= v_now AND (valid_until IS NULL OR valid_until > v_now)
    ORDER BY valid_from DESC, id LIMIT 1 FOR UPDATE;

  IF v_license.id IS NULL THEN
    RETURN public.validate_account_trial(p_customer_id, p_machine_id);
  END IF;

  IF NOT COALESCE(p_reactivate, false)
    AND NOT EXISTS (
      SELECT 1 FROM public.license_devices
      WHERE user_id = v_user_id AND machine_id = p_machine_id
    )
    AND EXISTS (
      SELECT 1 FROM public.devices AS d
      JOIN public.licenses AS l ON l.id = d.license_id
      WHERE l.customer_id = p_customer_id AND d.device_hash = p_machine_id
        AND d.revoked_at IS NOT NULL
    )
  THEN
    SELECT count(*) INTO v_count FROM public.license_devices WHERE user_id = v_user_id;
    IF v_count < v_license.max_devices THEN
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'machineId', machine_id, 'name', device_name, 'last_seen_at', last_seen_at
      ) ORDER BY created_at), '[]'::jsonb) INTO v_devices
        FROM public.license_devices WHERE user_id = v_user_id;
      RETURN pg_catalog.jsonb_build_object(
        'allowed', false, 'kind', 'license', 'expires_at', v_license.valid_until,
        'server_time', v_now, 'offline_grace_until', NULL,
        'plan_code', v_license.plan_code, 'max_devices', v_license.max_devices,
        'devices', v_devices, 'code', 'DEVICE_REACTIVATION_REQUIRED',
        'message', 'Este computador foi removido. Reative-o para voltar a usá-lo.'
      );
    END IF;
  END IF;

  RETURN public.validate_device_entitlement_original(p_customer_id, p_machine_id, p_device_label);
END;
$function$;
