CREATE TABLE public.payment_orders (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  order_nsu text NOT NULL UNIQUE CHECK (pg_catalog.btrim(order_nsu) <> ''),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  plan_type text NOT NULL CHECK (plan_type IN ('solo', 'multi')),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'paid', 'canceled', 'refunded')
  ),
  checkout_url text,
  transaction_nsu text,
  slug text,
  capture_method text,
  receipt_url text,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT payment_orders_plan_amount_check CHECK (
    (plan_type = 'solo' AND amount_cents = 3000)
    OR (plan_type = 'multi' AND amount_cents = 5000)
  )
);

CREATE INDEX payment_orders_user_created_at_idx
  ON public.payment_orders (user_id, created_at DESC);

ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.payment_orders FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.payment_orders TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_orders TO service_role;

CREATE POLICY payment_orders_select_own
  ON public.payment_orders
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE FUNCTION public.fulfill_infinitepay_payment(
  p_order_nsu text,
  p_transaction_nsu text,
  p_slug text,
  p_capture_method text,
  p_receipt_url text,
  p_amount_cents integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_payment public.payment_orders%ROWTYPE;
  v_customer public.customers%ROWTYPE;
  v_order_id uuid;
  v_license_id uuid;
  v_plan_code text;
  v_max_devices integer;
  v_product_code text;
BEGIN
  IF p_order_nsu IS NULL OR pg_catalog.btrim(p_order_nsu) = ''
    OR p_transaction_nsu IS NULL OR pg_catalog.btrim(p_transaction_nsu) = ''
    OR p_slug IS NULL OR pg_catalog.btrim(p_slug) = '' THEN
    RAISE EXCEPTION 'Invalid InfinitePay transaction identifiers' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_payment
  FROM public.payment_orders
  WHERE order_nsu = p_order_nsu
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment order not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_payment.status = 'paid' THEN
    RETURN pg_catalog.jsonb_build_object(
      'paid', true, 'already_processed', true, 'order_nsu', v_payment.order_nsu
    );
  END IF;
  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'Payment order is not pending' USING ERRCODE = '55000';
  END IF;
  IF p_amount_cents IS DISTINCT FROM v_payment.amount_cents THEN
    RAISE EXCEPTION 'Payment amount does not match the order' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_customer
  FROM public.customers
  WHERE auth_user_id = v_payment.user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer record not found for payment order' USING ERRCODE = 'P0002';
  END IF;

  v_plan_code := CASE v_payment.plan_type
    WHEN 'solo' THEN 'solo_30'
    WHEN 'multi' THEN 'multi_50'
  END;
  v_max_devices := CASE v_payment.plan_type WHEN 'solo' THEN 1 WHEN 'multi' THEN 2 END;
  v_product_code := CASE v_payment.plan_type
    WHEN 'solo' THEN 'faderdeck_solo_30'
    WHEN 'multi' THEN 'faderdeck_multi_50'
  END;

  UPDATE public.payment_orders
  SET status = 'paid',
      transaction_nsu = p_transaction_nsu,
      slug = p_slug,
      capture_method = NULLIF(pg_catalog.btrim(p_capture_method), ''),
      receipt_url = NULLIF(pg_catalog.btrim(p_receipt_url), ''),
      paid_at = pg_catalog.now()
  WHERE id = v_payment.id;

  INSERT INTO public.orders (
    customer_id, provider, provider_order_id, amount_minor, currency, status
  ) VALUES (
    v_customer.id, 'infinitepay', v_payment.order_nsu, v_payment.amount_cents, 'BRL', 'paid'
  )
  ON CONFLICT (provider, provider_order_id) WHERE provider_order_id IS NOT NULL
  DO UPDATE SET status = 'paid', amount_minor = EXCLUDED.amount_minor, currency = EXCLUDED.currency
  RETURNING id INTO v_order_id;

  INSERT INTO public.licenses (
    customer_id, order_id, product_code, status, plan_code, max_devices
  ) VALUES (
    v_customer.id, v_order_id, v_product_code, 'active', v_plan_code, v_max_devices
  )
  RETURNING id INTO v_license_id;

  UPDATE public.trials
  SET status = 'cancelled', updated_at = pg_catalog.now()
  WHERE customer_id = v_customer.id AND status IN ('pending', 'active');

  UPDATE public.device_trials
  SET enabled = false
  WHERE first_user_id = v_payment.user_id
     OR pg_catalog.lower(first_email) = pg_catalog.lower(v_customer.email);

  RETURN pg_catalog.jsonb_build_object(
    'paid', true,
    'already_processed', false,
    'order_nsu', v_payment.order_nsu,
    'plan_code', v_plan_code,
    'max_devices', v_max_devices,
    'license_id', v_license_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fulfill_infinitepay_payment(text, text, text, text, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_infinitepay_payment(text, text, text, text, text, integer)
  TO service_role;
