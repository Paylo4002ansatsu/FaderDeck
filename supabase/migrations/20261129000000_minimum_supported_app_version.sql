CREATE TABLE public.app_config (
  key text PRIMARY KEY CHECK (key IN ('min_supported_version', 'latest_version')),
  value text NOT NULL CHECK (
    value ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$'
  ),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.app_config ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.app_config FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.app_config TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.app_config TO service_role;

CREATE POLICY app_config_public_read
  ON public.app_config
  FOR SELECT
  TO anon, authenticated
  USING (true);

INSERT INTO public.app_config (key, value)
VALUES
  ('min_supported_version', '1.0.12'),
  ('latest_version', '1.0.12');
