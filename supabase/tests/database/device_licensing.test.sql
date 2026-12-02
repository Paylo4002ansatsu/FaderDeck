BEGIN;
SELECT extensions.plan(54);

INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-000000000201', 'solo@example.invalid'),
  ('00000000-0000-4000-8000-000000000202', 'multi@example.invalid'),
  ('00000000-0000-4000-8000-000000000203', 'trial@example.invalid'),
  ('00000000-0000-4000-8000-000000000204', 'legacy@example.invalid'),
  ('00000000-0000-4000-8000-000000000205', 'legacy-license@example.invalid'),
  ('00000000-0000-4000-8000-000000000206', 'second-trial@example.invalid'),
  ('00000000-0000-4000-8000-000000000207', 'five-days@example.invalid'),
  ('00000000-0000-4000-8000-000000000208', 'shared-machine@example.invalid'),
  ('00000000-0000-4000-8000-000000000209', 'email-history@example.invalid'),
  ('00000000-0000-4000-8000-000000000210', 'new-trial@example.invalid');
INSERT INTO public.customers (id, auth_user_id, email) VALUES
  ('10000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000201', 'solo@example.invalid'),
  ('10000000-0000-4000-8000-000000000202', '00000000-0000-4000-8000-000000000202', 'multi@example.invalid'),
  ('10000000-0000-4000-8000-000000000203', '00000000-0000-4000-8000-000000000203', 'trial@example.invalid'),
  ('10000000-0000-4000-8000-000000000204', '00000000-0000-4000-8000-000000000204', 'legacy@example.invalid'),
  ('10000000-0000-4000-8000-000000000205', '00000000-0000-4000-8000-000000000205', 'legacy-license@example.invalid'),
  ('10000000-0000-4000-8000-000000000206', '00000000-0000-4000-8000-000000000206', 'second-trial@example.invalid'),
  ('10000000-0000-4000-8000-000000000207', '00000000-0000-4000-8000-000000000207', 'five-days@example.invalid'),
  ('10000000-0000-4000-8000-000000000208', '00000000-0000-4000-8000-000000000208', 'shared-machine@example.invalid'),
  ('10000000-0000-4000-8000-000000000209', '00000000-0000-4000-8000-000000000209', 'email-history@example.invalid'),
  ('10000000-0000-4000-8000-000000000210', '00000000-0000-4000-8000-000000000210', 'new-trial@example.invalid');
INSERT INTO public.licenses (customer_id, product_code, status, plan_code, max_devices) VALUES
  ('10000000-0000-4000-8000-000000000201', 'solo', 'active', 'solo_30', 1),
  ('10000000-0000-4000-8000-000000000202', 'multi', 'active', 'multi_50', 2),
  ('10000000-0000-4000-8000-000000000205', 'legacy', 'active', 'solo_30', 1);
INSERT INTO public.license_devices (user_id, machine_id, device_name)
VALUES ('00000000-0000-4000-8000-000000000202', repeat('c', 64), 'Existing');
INSERT INTO public.devices (license_id, device_hash, device_label)
SELECT id, repeat('6', 64), 'Legacy' FROM public.licenses WHERE product_code = 'legacy';

SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000201', repeat('a', 64), 'First')->>'allowed',
  'true', 'Individual activates first computer');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000201', repeat('b', 64), 'Second')->>'code',
  'DEVICE_LIMIT_REACHED', 'Individual blocks second computer');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000202', repeat('c', 64), 'First')->>'allowed',
  'true', 'Multi activates first computer');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000202', repeat('d', 64), 'Second')->>'allowed',
  'true', 'Multi activates second computer');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000202', repeat('e', 64), 'Third')->>'code',
  'DEVICE_LIMIT_REACHED', 'Multi blocks third computer');
SELECT extensions.is(
  public.remove_license_device('10000000-0000-4000-8000-000000000201', repeat('a', 64)),
  false, 'Legacy removal cannot free a Solo slot');
SELECT extensions.is(
  public.transfer_license_device('10000000-0000-4000-8000-000000000201', repeat('a', 64), repeat('b', 64), 'Second')->>'allowed',
  'true', 'First Solo transfer activates the replacement');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000201', repeat('a', 64), 'First', true)->>'code',
  'DEVICE_LIMIT_REACHED', 'Explicit reactivation cannot bypass the plan limit');
SELECT extensions.is(
  public.transfer_license_device('10000000-0000-4000-8000-000000000201', repeat('b', 64), repeat('a', 64), 'First')->>'allowed',
  'false', 'A second Solo transfer is blocked during cooldown');
SELECT extensions.is(
  (SELECT revoked_at IS NOT NULL FROM public.devices d JOIN public.licenses l ON l.id = d.license_id
    WHERE l.customer_id = '10000000-0000-4000-8000-000000000201' AND d.device_hash = repeat('a', 64)),
  true, 'Previous Solo device is revoked');
SELECT extensions.is(
  (public.validate_device_entitlement('10000000-0000-4000-8000-000000000201', repeat('a', 64), 'First')->>'transfer_available_at')::timestamptz,
  now() + interval '90 days', 'Solo cooldown reports the next transfer date');
UPDATE public.licenses SET device_transferred_at = now() - interval '90 days'
  WHERE customer_id = '10000000-0000-4000-8000-000000000201';
SELECT extensions.is(
  public.transfer_license_device('10000000-0000-4000-8000-000000000201', repeat('b', 64), repeat('a', 64), 'First')->>'allowed',
  'true', 'Solo transfer is permitted after 90 days');
SELECT extensions.is(
  (SELECT count(*) FROM public.license_devices WHERE user_id = '00000000-0000-4000-8000-000000000201'),
  1::bigint, 'Solo retains exactly one active device');
SELECT extensions.is(
  public.remove_license_device('10000000-0000-4000-8000-000000000201', repeat('c', 64)),
  false, 'Cannot remove another customer device');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000205', repeat('5', 64), 'New')->>'code',
  'DEVICE_LIMIT_REACHED', 'Legacy device registration is honored');
SELECT extensions.is(
  public.remove_license_device('10000000-0000-4000-8000-000000000205', repeat('6', 64)),
  false, 'Legacy device cannot be freely removed');
SELECT extensions.is(
  public.transfer_license_device('10000000-0000-4000-8000-000000000205', repeat('6', 64), repeat('5', 64), 'New')->>'allowed',
  'true', 'Legacy device can be transferred');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000205', repeat('6', 64), 'Legacy')->>'code',
  'DEVICE_LIMIT_REACHED', 'Removed legacy device is not silently restored');

SELECT extensions.is(
  public.transfer_license_device('10000000-0000-4000-8000-000000000202', repeat('d', 64), repeat('e', 64), 'Third')->>'allowed',
  'true', 'Multi can replace an occupied slot');
SELECT extensions.is(
  public.transfer_license_device('10000000-0000-4000-8000-000000000202', repeat('e', 64), repeat('d', 64), 'Second')->>'allowed',
  'false', 'Multi slot cannot be replaced again during cooldown');
SELECT extensions.is(
  (SELECT count(*) FROM public.license_devices WHERE user_id = '00000000-0000-4000-8000-000000000202'),
  2::bigint, 'Multi retains exactly two active devices');
SELECT extensions.is(
  (SELECT revoked_at IS NOT NULL FROM public.devices d JOIN public.licenses l ON l.id = d.license_id
    WHERE l.customer_id = '10000000-0000-4000-8000-000000000202' AND d.device_hash = repeat('d', 64)),
  true, 'Multi replacement revokes the old machine');
UPDATE public.license_devices SET transferred_at = now() - interval '30 days'
  WHERE user_id = '00000000-0000-4000-8000-000000000202' AND machine_id = repeat('e', 64);
SELECT extensions.is(
  public.transfer_license_device('10000000-0000-4000-8000-000000000202', repeat('e', 64), repeat('d', 64), 'Second')->>'allowed',
  'true', 'Multi slot may be replaced after 30 days');
SELECT extensions.is(
  public.transfer_license_device('10000000-0000-4000-8000-000000000202', repeat('c', 64), repeat('e', 64), 'Third')->>'allowed',
  'true', 'Other Multi slot has an independent cooldown');
SELECT extensions.is(
  public.transfer_license_device('10000000-0000-4000-8000-000000000202', repeat('e', 64), repeat('c', 64), 'First')->>'allowed',
  'false', 'Replacement retains its slot cooldown');
UPDATE public.license_devices SET transferred_at = now() - interval '30 days'
  WHERE user_id = '00000000-0000-4000-8000-000000000202' AND machine_id = repeat('e', 64);
SELECT extensions.is(
  public.transfer_license_device('10000000-0000-4000-8000-000000000202', repeat('e', 64), repeat('c', 64), 'First')->>'allowed',
  'true', 'Other Multi slot returns after its cooldown');

SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000210', repeat('e', 64), 'New')->>'allowed',
  'true', 'A new account and device start a trial on first validation');
SELECT extensions.is(
  (SELECT ends_at - starts_at FROM public.trials WHERE customer_id = '10000000-0000-4000-8000-000000000210'),
  interval '7 days', 'New account trial lasts exactly seven days');
SELECT extensions.is(
  (SELECT trial_expires_at FROM public.device_trials WHERE machine_id = repeat('e', 64)),
  (SELECT ends_at FROM public.trials WHERE customer_id = '10000000-0000-4000-8000-000000000210'),
  'New device uses the same server-calculated UTC expiry as the account');

INSERT INTO public.device_trials (machine_id, trial_started_at, trial_expires_at)
VALUES (repeat('f', 64), now() - interval '8 days', now() - interval '1 day');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000203', repeat('f', 64), 'Used')->>'allowed',
  'false', 'Expired device trial is not restarted for a new account');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000206', repeat('f', 64), 'Used')->>'allowed',
  'false', 'Another account cannot restart the expired device trial');
SELECT extensions.is(
  (SELECT ends_at FROM public.trials WHERE customer_id = '10000000-0000-4000-8000-000000000206'),
  (SELECT trial_expires_at FROM public.device_trials WHERE machine_id = repeat('f', 64)),
  'Another account retains the original device trial expiry');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000203', repeat('9', 64), 'New')->>'allowed',
  'false', 'A different computer cannot restart the account trial');
INSERT INTO public.trials (customer_id, starts_at, ends_at, status)
VALUES ('10000000-0000-4000-8000-000000000204', now() - interval '8 days', now() - interval '1 day', 'expired');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000204', repeat('8', 64), 'Legacy')->>'allowed',
  'false', 'Legacy trial is preserved for the first computer');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000204', repeat('7', 64), 'New')->>'allowed',
  'false', 'A later computer cannot restart the legacy account trial');

INSERT INTO public.trials (customer_id, starts_at, ends_at, status, device_trial_bound)
VALUES
  ('10000000-0000-4000-8000-000000000207', now() - interval '2 days', now() + interval '5 days', 'active', true),
  ('10000000-0000-4000-8000-000000000208', now() - interval '2 days', now() + interval '5 days', 'active', true);
SELECT extensions.is(
  (public.validate_device_entitlement('10000000-0000-4000-8000-000000000207', repeat('1', 64), 'First')->>'expires_at')::timestamptz,
  now() + interval '5 days', 'First computer uses the original account expiry');
SELECT extensions.is(
  (public.validate_device_entitlement('10000000-0000-4000-8000-000000000207', repeat('2', 64), 'Second')->>'expires_at')::timestamptz,
  now() + interval '5 days', 'Second computer inherits five remaining days');
SELECT extensions.is(
  (SELECT trial_expires_at FROM public.device_trials WHERE machine_id = repeat('2', 64)),
  now() + interval '5 days', 'Second computer stores the original expiry');
SELECT extensions.is(
  (SELECT first_user_id FROM public.device_trials WHERE machine_id = repeat('2', 64)),
  '00000000-0000-4000-8000-000000000207'::uuid, 'New machine records the authenticated account');
SELECT extensions.is(
  (SELECT first_email FROM public.device_trials WHERE machine_id = repeat('2', 64)),
  'five-days@example.invalid', 'New machine records the account email');
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000208', repeat('f', 64), 'Used')->>'allowed',
  'false', 'An expired machine blocks an otherwise active account');
SELECT extensions.is(
  (public.validate_device_entitlement('10000000-0000-4000-8000-000000000208', repeat('f', 64), 'Used')->>'expires_at')::timestamptz,
  now() - interval '1 day', 'An expired machine provides the more restrictive expiry');
SELECT extensions.is(
  (public.validate_device_entitlement('10000000-0000-4000-8000-000000000208', repeat('3', 64), 'New')->>'expires_at')::timestamptz,
  now() + interval '5 days', 'Another machine retains the account expiry');
INSERT INTO public.device_trials (machine_id, first_email, trial_started_at, trial_expires_at)
VALUES (repeat('4', 64), 'email-history@example.invalid', now() - interval '3 days', now() + interval '4 days');
SELECT extensions.is(
  (public.validate_device_entitlement('10000000-0000-4000-8000-000000000209', repeat('0', 64), 'New')->>'expires_at')::timestamptz,
  now() + interval '4 days', 'Existing email history prevents an account trial reset');
SELECT extensions.is(
  (SELECT ends_at FROM public.trials WHERE customer_id = '10000000-0000-4000-8000-000000000209'),
  now() + interval '4 days', 'Account trial is created from prior email history');
SELECT extensions.ok(
  NOT pg_catalog.has_function_privilege('authenticated', 'public.validate_account_trial(uuid,text)', 'EXECUTE'),
  'Authenticated clients cannot invoke the trial helper directly');
SELECT extensions.ok(
  NOT pg_catalog.has_function_privilege('authenticated', 'public.validate_device_entitlement(uuid,text,text)', 'EXECUTE'),
  'Authenticated clients cannot invoke privileged validation directly');
SELECT extensions.ok(
  NOT pg_catalog.has_function_privilege('authenticated', 'public.validate_device_entitlement(uuid,text,text,boolean)', 'EXECUTE')
  AND NOT pg_catalog.has_function_privilege('authenticated', 'public.validate_device_entitlement_original(uuid,text,text)', 'EXECUTE'),
  'Authenticated clients cannot invoke reactivation or bypass validation');
SELECT extensions.ok(
  NOT pg_catalog.has_table_privilege('authenticated', 'public.license_devices', 'INSERT')
  AND NOT pg_catalog.has_table_privilege('authenticated', 'public.device_trials', 'INSERT'),
  'Authenticated clients cannot bypass device and trial registration');
SELECT extensions.ok(
  NOT pg_catalog.has_table_privilege('authenticated', 'public.device_trials', 'SELECT'),
  'Authenticated clients have no direct read access to device trials');
SELECT extensions.ok(
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'device_trials'
      AND policyname = 'device_trials_deny_clients' AND permissive = 'RESTRICTIVE'
  ),
  'Device trials have an explicit restrictive client policy');
GRANT SELECT ON public.device_trials TO authenticated;
CREATE POLICY test_permissive_read ON public.device_trials
  FOR SELECT TO authenticated USING (true);
SET LOCAL ROLE authenticated;
SELECT extensions.is(
  (SELECT count(*) FROM public.device_trials),
  0::bigint, 'Restrictive policy blocks device trial reads even with a permissive policy');
RESET ROLE;
DROP POLICY test_permissive_read ON public.device_trials;
REVOKE SELECT ON public.device_trials FROM authenticated;
SET LOCAL ROLE service_role;
SELECT extensions.is(
  public.validate_device_entitlement('10000000-0000-4000-8000-000000000202', repeat('c', 64), 'First')->>'allowed',
  'true', 'Service role can validate devices');
SELECT extensions.is(
  (public.validate_device_entitlement('10000000-0000-4000-8000-000000000207', repeat('2', 64), 'Second')->>'expires_at')::timestamptz,
  now() + interval '5 days', 'Service role can validate the account trial helper');
RESET ROLE;

SELECT * FROM extensions.finish();
ROLLBACK;
