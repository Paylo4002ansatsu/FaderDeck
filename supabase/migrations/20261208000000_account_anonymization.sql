ALTER TABLE public.payment_orders
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.payment_orders
  DROP CONSTRAINT payment_orders_user_id_fkey,
  ADD CONSTRAINT payment_orders_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE SET NULL;

CREATE FUNCTION public.anonymize_account_data(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_auth_email text;
  v_customer_id uuid;
  v_customer_email text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User id is required' USING ERRCODE = '22023';
  END IF;

  SELECT email INTO v_auth_email
  FROM auth.users
  WHERE id = p_user_id
  FOR UPDATE;

  SELECT id, email INTO v_customer_id, v_customer_email
  FROM public.customers
  WHERE auth_user_id = p_user_id
  FOR UPDATE;

  UPDATE public.payment_orders
  SET user_id = NULL,
      checkout_url = NULL,
      status = CASE WHEN status = 'pending' THEN 'canceled' ELSE status END
  WHERE user_id = p_user_id;

  DELETE FROM public.license_devices
  WHERE user_id = p_user_id;

  DELETE FROM public.devices AS device
  USING public.licenses AS license
  WHERE device.license_id = license.id
    AND license.customer_id = v_customer_id;

  DELETE FROM public.trials
  WHERE customer_id = v_customer_id;

  DELETE FROM public.device_trials
  WHERE first_user_id = p_user_id
    OR (
      v_auth_email IS NOT NULL
      AND pg_catalog.lower(first_email) = pg_catalog.lower(v_auth_email)
    )
    OR (
      v_customer_email IS NOT NULL
      AND pg_catalog.lower(first_email) = pg_catalog.lower(v_customer_email)
    );

  IF v_customer_id IS NOT NULL THEN
    UPDATE public.customers
    SET auth_user_id = NULL,
        email = 'deleted-' || v_customer_id::text || '@anonymized.invalid'
    WHERE id = v_customer_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'anonymized', true,
    'commercial_records_preserved', v_customer_id IS NOT NULL
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.anonymize_account_data(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.anonymize_account_data(uuid) TO service_role;
