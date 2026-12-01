BEGIN;
SELECT extensions.plan(31);

INSERT INTO auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
) VALUES
  ('00000000-0000-4000-8000-000000000301', 'authenticated', 'authenticated', 'payment-owner@example.invalid', '', pg_catalog.now(), pg_catalog.now(), pg_catalog.now()),
  ('00000000-0000-4000-8000-000000000302', 'authenticated', 'authenticated', 'payment-other@example.invalid', '', pg_catalog.now(), pg_catalog.now(), pg_catalog.now()),
  ('00000000-0000-4000-8000-000000000303', 'authenticated', 'authenticated', 'payment-expired@example.invalid', '', pg_catalog.now(), pg_catalog.now(), pg_catalog.now());

INSERT INTO public.customers (id, auth_user_id, email) VALUES
  ('10000000-0000-4000-8000-000000000301', '00000000-0000-4000-8000-000000000301', 'payment-owner@example.invalid'),
  ('10000000-0000-4000-8000-000000000302', '00000000-0000-4000-8000-000000000302', 'payment-other@example.invalid'),
  ('10000000-0000-4000-8000-000000000303', '00000000-0000-4000-8000-000000000303', 'payment-expired@example.invalid');

INSERT INTO public.payment_orders (order_nsu, user_id, plan_type, amount_cents, status, slug) VALUES
  ('FD-pgtap-solo', '00000000-0000-4000-8000-000000000301', 'solo', 3000, 'pending', 'slug-solo'),
  ('FD-pgtap-multi', '00000000-0000-4000-8000-000000000301', 'multi', 5000, 'pending', 'slug-multi'),
  ('FD-pgtap-late-solo', '00000000-0000-4000-8000-000000000301', 'solo', 3000, 'pending', 'slug-late'),
  ('FD-pgtap-other', '00000000-0000-4000-8000-000000000302', 'solo', 3000, 'pending', 'slug-other'),
  ('FD-pgtap-expired', '00000000-0000-4000-8000-000000000303', 'solo', 3000, 'pending', 'slug-expired');

INSERT INTO public.trials (customer_id, starts_at, ends_at, status, device_trial_bound)
VALUES (
  '10000000-0000-4000-8000-000000000301',
  pg_catalog.now() - interval '1 day',
  pg_catalog.now() + interval '6 days',
  'active',
  true
), (
  '10000000-0000-4000-8000-000000000303',
  pg_catalog.now() - interval '8 days',
  pg_catalog.now() - interval '1 day',
  'expired',
  true
);
INSERT INTO public.device_trials (
  machine_id, first_user_id, first_email, trial_started_at, trial_expires_at, enabled
) VALUES (
  pg_catalog.repeat('a', 64),
  '00000000-0000-4000-8000-000000000301',
  'payment-owner@example.invalid',
  pg_catalog.now() - interval '1 day',
  pg_catalog.now() + interval '6 days',
  true
), (
  pg_catalog.repeat('b', 64),
  '00000000-0000-4000-8000-000000000303',
  'payment-expired@example.invalid',
  pg_catalog.now() - interval '8 days',
  pg_catalog.now() - interval '1 day',
  true
);

SELECT extensions.ok(
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = 'public.payment_orders'::pg_catalog.regclass),
  'payment_orders has row-level security enabled'
);
SELECT extensions.ok(
  NOT pg_catalog.has_table_privilege('anon', 'public.payment_orders', 'SELECT'),
  'anonymous users cannot read payment orders'
);
SELECT extensions.ok(
  pg_catalog.has_table_privilege('authenticated', 'public.payment_orders', 'SELECT'),
  'authenticated users can read payment orders subject to RLS'
);
SELECT extensions.ok(
  NOT pg_catalog.has_table_privilege('authenticated', 'public.payment_orders', 'INSERT')
  AND NOT pg_catalog.has_table_privilege('authenticated', 'public.payment_orders', 'UPDATE'),
  'authenticated users cannot write payment orders'
);
SELECT extensions.ok(
  pg_catalog.has_table_privilege('service_role', 'public.payment_orders', 'INSERT')
  AND pg_catalog.has_table_privilege('service_role', 'public.payment_orders', 'UPDATE'),
  'service_role can create and update payment orders'
);
SELECT extensions.ok(
  NOT pg_catalog.has_function_privilege('anon', 'public.fulfill_infinitepay_payment(text,text,text,text,text,integer)', 'EXECUTE'),
  'anonymous users cannot execute payment fulfillment'
);
SELECT extensions.ok(
  NOT pg_catalog.has_function_privilege('authenticated', 'public.fulfill_infinitepay_payment(text,text,text,text,text,integer)', 'EXECUTE'),
  'authenticated users cannot execute payment fulfillment'
);
SELECT extensions.ok(
  pg_catalog.has_function_privilege('service_role', 'public.fulfill_infinitepay_payment(text,text,text,text,text,integer)', 'EXECUTE'),
  'service_role can execute payment fulfillment'
);

SET LOCAL ROLE authenticated;
SELECT pg_catalog.set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000301', true);
SELECT pg_catalog.set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000301","role":"authenticated"}', true);
SELECT extensions.is((SELECT count(*) FROM public.payment_orders), 3::bigint, 'customer reads only their own payment orders');
SELECT extensions.is((SELECT count(*) FROM public.payment_orders WHERE order_nsu = 'FD-pgtap-other'), 0::bigint, 'customer cannot read another user payment order');
RESET ROLE;

SET LOCAL ROLE service_role;
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000303', repeat('b', 64), 'Test')->>'code',
  'TRIAL_EXPIRED', 'Expired trial blocks access before payment'
);
SELECT extensions.is(
  public.fulfill_infinitepay_payment('FD-pgtap-solo', 'txn-solo', 'slug-solo', 'pix', 'https://receipt.invalid/solo', 3000)->>'paid',
  'true', 'confirmed Solo order is fulfilled'
);
SELECT extensions.is((SELECT status FROM public.payment_orders WHERE order_nsu = 'FD-pgtap-solo'), 'paid', 'payment order is marked paid');
SELECT extensions.is((SELECT status FROM public.orders WHERE provider = 'infinitepay' AND provider_order_id = 'FD-pgtap-solo'), 'paid', 'commercial order is created as paid');
SELECT extensions.is((SELECT plan_code FROM public.licenses WHERE order_id = (SELECT id FROM public.orders WHERE provider_order_id = 'FD-pgtap-solo')), 'solo_30', 'Solo purchase maps to solo_30');
SELECT extensions.is((SELECT max_devices FROM public.licenses WHERE order_id = (SELECT id FROM public.orders WHERE provider_order_id = 'FD-pgtap-solo')), 1, 'Solo license allows one device');
SELECT extensions.is((SELECT status FROM public.trials WHERE customer_id = '10000000-0000-4000-8000-000000000301'), 'cancelled', 'purchase terminates the account trial');
SELECT extensions.is((SELECT enabled FROM public.device_trials WHERE machine_id = pg_catalog.repeat('a', 64)), false, 'purchase disables the account device trial');
SELECT extensions.is(
  public.fulfill_infinitepay_payment('FD-pgtap-expired', 'txn-expired', 'slug-expired', 'pix', NULL, 3000)->>'paid',
  'true', 'Payment is fulfilled for an expired trial'
);
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000303', repeat('b', 64), 'Test')->>'kind',
  'license', 'Paid license supersedes the expired trial on the same device'
);
SELECT extensions.is(
  public.fulfill_infinitepay_payment('FD-pgtap-solo', 'txn-solo', 'slug-solo', 'pix', 'https://receipt.invalid/solo', 3000)->>'already_processed',
  'true', 'repeated fulfillment is idempotent'
);
SELECT extensions.is((SELECT count(*) FROM public.licenses WHERE order_id = (SELECT id FROM public.orders WHERE provider_order_id = 'FD-pgtap-solo')), 1::bigint, 'duplicate fulfillment does not create a second license');
SELECT extensions.throws_ok(
  $$SELECT public.fulfill_infinitepay_payment('FD-pgtap-multi', 'txn-wrong', 'slug-multi', 'pix', NULL, 4999)$$,
  '22023', 'Payment amount does not match the order', 'mismatched amount cannot fulfill an order'
);
SELECT extensions.is((SELECT status FROM public.payment_orders WHERE order_nsu = 'FD-pgtap-multi'), 'pending', 'amount mismatch leaves payment order pending');
INSERT INTO public.devices (license_id, device_hash)
SELECT id, pg_catalog.repeat('c', 64) FROM public.licenses
WHERE order_id = (SELECT id FROM public.orders WHERE provider_order_id = 'FD-pgtap-solo');
SELECT extensions.is(
  public.fulfill_infinitepay_payment('FD-pgtap-multi', 'txn-multi', 'slug-multi', 'pix', NULL, 5000)->>'plan_code',
  'multi_50', 'confirmed Multi order maps to multi_50'
);
SELECT extensions.is((SELECT max_devices FROM public.licenses WHERE order_id = (SELECT id FROM public.orders WHERE provider_order_id = 'FD-pgtap-multi')), 2, 'Multi license allows two devices');
SELECT extensions.is((SELECT count(*) FROM public.licenses WHERE customer_id = '10000000-0000-4000-8000-000000000301' AND status = 'active'), 1::bigint, 'upgrade keeps one active license');
SELECT extensions.is((SELECT count(*) FROM public.devices d JOIN public.licenses l ON l.id = d.license_id WHERE l.order_id = (SELECT id FROM public.orders WHERE provider_order_id = 'FD-pgtap-multi') AND d.device_hash = repeat('c', 64)), 1::bigint, 'upgrade preserves devices on the existing license');
SELECT extensions.is(public.fulfill_infinitepay_payment('FD-pgtap-late-solo', 'txn-late', 'slug-late', 'pix', NULL, 3000)->>'plan_code', 'multi_50', 'late Solo payment cannot downgrade Multi');
SELECT extensions.is((SELECT count(*) FROM public.licenses WHERE customer_id = '10000000-0000-4000-8000-000000000301' AND status = 'active'), 1::bigint, 'late payment creates no duplicate active license');
SELECT extensions.is((SELECT status FROM public.payment_orders WHERE order_nsu = 'FD-pgtap-late-solo'), 'paid', 'late paid order is still recorded');
RESET ROLE;

SELECT * FROM extensions.finish();
ROLLBACK;
