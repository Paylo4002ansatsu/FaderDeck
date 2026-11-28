DROP POLICY IF EXISTS "Authenticated users can claim new device trial" ON public.device_trials;
DROP POLICY IF EXISTS "Authenticated users can read device trials" ON public.device_trials;
DROP POLICY IF EXISTS "Users can claim new device trial" ON public.device_trials;
DROP POLICY IF EXISTS "Users can read device trials" ON public.device_trials;
DROP POLICY IF EXISTS "Users can manage own devices" ON public.license_devices;

REVOKE ALL ON public.device_trials FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.license_devices FROM PUBLIC, anon, authenticated;

CREATE POLICY device_trials_deny_clients
  ON public.device_trials AS RESTRICTIVE
  FOR ALL TO anon, authenticated
  USING (false)
  WITH CHECK (false);
