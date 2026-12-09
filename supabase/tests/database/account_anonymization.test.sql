BEGIN;
SELECT extensions.plan(17);

INSERT INTO auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
) VALUES
  ('00000000-0000-4000-8000-000000000401', 'authenticated', 'authenticated', 'delete-owner@example.invalid', '', pg_catalog.now(), pg_catalog.now(), pg_catalog.now()),
  ('00000000-0000-4000-8000-000000000402', 'authenticated', 'authenticated', 'delete-other@example.invalid', '', pg_catalog.now(), pg_catalog.now(), pg_catalog.now());

INSERT INTO public.customers (id, auth_user_id, email) VALUES
  ('10000000-0000-4000-8000-000000000401', '00000000-0000-4000-8000-000000000401', 'delete-owner@example.invalid'),
  ('10000000-0000-4000-8000-000000000402', '00000000-0000-4000-8000-000000000402', 'delete-other@example.invalid');

INSERT INTO public.orders (id, customer_id, provider, provider_order_id, amount_minor, currency, status)
VALUES (
  '20000000-0000-4000-8000-000000000401',
  '10000000-0000-4000-8000-000000000401',
  'infinitepay', 'delete-order', 3000, 'BRL', 'paid'
);
INSERT INTO public.licenses (id, customer_id, order_id, product_code, status, plan_code, max_devices)
VALUES (
  '30000000-0000-4000-8000-000000000401',
  '10000000-0000-4000-8000-000000000401',
  '20000000-0000-4000-8000-000000000401',
  'faderdeck_solo_30', 'active', 'solo_30', 1
);
INSERT INTO public.devices (license_id, device_hash, device_label)
VALUES ('30000000-0000-4000-8000-000000000401', pg_catalog.repeat('a', 64), 'Owner computer');
INSERT INTO public.trials (customer_id, starts_at, ends_at, status)
VALUES (
  '10000000-0000-4000-8000-000000000401',
  pg_catalog.now() - interval '1 day',
  pg_catalog.now() + interval '6 days',
  'active'
);
INSERT INTO public.license_devices (user_id, machine_id, device_name)
VALUES ('00000000-0000-4000-8000-000000000401', pg_catalog.repeat('a', 64), 'Owner computer');
INSERT INTO public.device_trials (
  machine_id, first_user_id, first_email, trial_started_at, trial_expires_at
) VALUES (
  pg_catalog.repeat('a', 64),
  '00000000-0000-4000-8000-000000000401',
  'delete-owner@example.invalid',
  pg_catalog.now() - interval '1 day',
  pg_catalog.now() + interval '6 days'
);
INSERT INTO public.payment_orders (
  order_nsu, user_id, plan_type, amount_cents, status, checkout_url
) VALUES
  ('FD-delete-paid', '00000000-0000-4000-8000-000000000401', 'solo', 3000, 'paid', 'https://checkout.invalid/paid'),
  ('FD-delete-pending', '00000000-0000-4000-8000-000000000401', 'multi', 5000, 'pending', 'https://checkout.invalid/pending');

SELECT extensions.ok(
  NOT pg_catalog.has_function_privilege('authenticated', 'public.anonymize_account_data(uuid)', 'EXECUTE'),
  'authenticated users cannot invoke account anonymization directly'
);
SELECT extensions.ok(
  pg_catalog.has_function_privilege('service_role', 'public.anonymize_account_data(uuid)', 'EXECUTE'),
  'service_role can invoke account anonymization'
);

SET LOCAL ROLE service_role;
SELECT extensions.is(
  public.anonymize_account_data('00000000-0000-4000-8000-000000000401')->>'anonymized',
  'true', 'account data is anonymized before deleting the auth user'
);
RESET ROLE;

SELECT extensions.is(
  (SELECT auth_user_id FROM public.customers WHERE id = '10000000-0000-4000-8000-000000000401'),
  NULL::uuid, 'customer is unlinked from the auth user'
);
SELECT extensions.is(
  (SELECT email FROM public.customers WHERE id = '10000000-0000-4000-8000-000000000401'),
  'deleted-10000000-0000-4000-8000-000000000401@anonymized.invalid',
  'customer email is replaced with a non-personal unique placeholder'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.orders WHERE customer_id = '10000000-0000-4000-8000-000000000401'),
  1::bigint, 'commercial order is retained'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.licenses WHERE customer_id = '10000000-0000-4000-8000-000000000401'),
  1::bigint, 'commercial license is retained'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.devices WHERE license_id = '30000000-0000-4000-8000-000000000401'),
  0::bigint, 'device identifiers and labels are removed'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.trials WHERE customer_id = '10000000-0000-4000-8000-000000000401'),
  0::bigint, 'non-fiscal account trial is removed'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.license_devices WHERE user_id = '00000000-0000-4000-8000-000000000401'),
  0::bigint, 'license device links are removed'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.device_trials WHERE machine_id = pg_catalog.repeat('a', 64)),
  0::bigint, 'device trial record containing personal links is removed'
);
SELECT extensions.is(
  (SELECT user_id FROM public.payment_orders WHERE order_nsu = 'FD-delete-paid'),
  NULL::uuid, 'retained payment record is unlinked from the auth user'
);
SELECT extensions.is(
  (SELECT status FROM public.payment_orders WHERE order_nsu = 'FD-delete-paid'),
  'paid', 'paid payment record remains available for fiscal obligations'
);
SELECT extensions.is(
  (SELECT checkout_url FROM public.payment_orders WHERE order_nsu = 'FD-delete-paid'),
  NULL::text, 'paid payment checkout token is removed'
);
SELECT extensions.is(
  (SELECT status FROM public.payment_orders WHERE order_nsu = 'FD-delete-pending'),
  'canceled', 'pending payment is canceled during account deletion'
);
SELECT extensions.is(
  (SELECT auth_user_id FROM public.customers WHERE id = '10000000-0000-4000-8000-000000000402'),
  '00000000-0000-4000-8000-000000000402'::uuid, 'other customer remains unchanged'
);

DELETE FROM auth.users WHERE id = '00000000-0000-4000-8000-000000000401';
SELECT extensions.is(
  (SELECT count(*) FROM auth.users WHERE id = '00000000-0000-4000-8000-000000000401'),
  0::bigint, 'auth user deletion succeeds without foreign key violations'
);

SELECT * FROM extensions.finish();
ROLLBACK;
