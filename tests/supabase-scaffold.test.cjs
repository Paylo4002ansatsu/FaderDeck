'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');

test('Supabase setup documents secure configuration and the approved schema migration', () => {
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  const config = fs.readFileSync(path.join(root, 'supabase/config.jsonc'), 'utf8');
  const setup = fs.readFileSync(path.join(root, 'supabase/README.md'), 'utf8');
  const migrationNotes = fs.readFileSync(path.join(root, 'supabase/migrations/README.md'), 'utf8');
  const functionNotes = fs.readFileSync(path.join(root, 'supabase/functions/README.md'), 'utf8');
  const migrationFiles = fs
    .readdirSync(path.join(root, 'supabase/migrations'))
    .filter((name) => name.endsWith('.sql'));
  const initialMigrationFile = '20261126013802_initial_commercial_schema.sql';
  const privilegeMigrationFile = '20261126025315_restrict_is_admin_anon_execution.sql';
  const paymentMigrationFile = '20261129011500_infinitepay_checkout.sql';
  const migration = fs.readFileSync(
    path.join(root, 'supabase/migrations', initialMigrationFile),
    'utf8',
  );
  const privilegeMigration = fs.readFileSync(
    path.join(root, 'supabase/migrations', privilegeMigrationFile),
    'utf8',
  );
  const paymentMigration = fs.readFileSync(
    path.join(root, 'supabase/migrations', paymentMigrationFile),
    'utf8',
  );
  const anonymizationMigration = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261208000000_account_anonymization.sql'),
    'utf8',
  );
  const accountDeleteFunction = fs.readFileSync(
    path.join(root, 'supabase/functions/account-delete/index.ts'),
    'utf8',
  );
  const functionFiles = fs
    .readdirSync(path.join(root, 'supabase/functions'))
    .filter((name) => name !== 'README.md');

  for (const variable of [
    'SUPABASE_URL',
    'SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_SECRET_KEY',
    'VITE_SUPABASE_URL',
    'VITE_SUPABASE_PUBLISHABLE_KEY',
    'INFINITEPAY_API_KEY',
    'INFINITEPAY_HANDLE',
  ]) {
    assert.match(envExample, new RegExp(`^${variable}=.*$`, 'm'));
  }
  assert.match(envExample, /^SUPABASE_SECRET_KEY=$/m);
  assert.match(envExample, /^INFINITEPAY_API_KEY=$/m);
  assert.match(envExample, /^INFINITEPAY_HANDLE=$/m);
  assert.match(envExample, /Server-only/);
  assert.match(envExample, /Never expose this variable/);
  assert.match(config, /"enable_signup": true/);
  assert.match(config, /"minimum_password_length": 8/);
  assert.match(config, /"password_requirements": "letters_digits"/);
  assert.match(config, /"enable_confirmations": true/);
  assert.match(config, /"otp_expiry": 3600/);
  assert.match(config, /"secure_password_change": true/);
  assert.match(config, /"require_current_password": true/);
  const seedConfig = config.match(/"seed": \{([\s\S]*?)\n\s{4}\},/)?.[1];
  assert.ok(seedConfig);
  assert.match(seedConfig, /"enabled": false/);
  assert.match(seedConfig, /"sql_paths": \[\]/);
  assert.match(setup, /modelo de dados aprovado/i);
  assert.match(setup, /RLS/i);
  assert.match(
    setup,
    /migrations iniciais foram aplicadas ao banco\s+local e ao projeto Supabase remoto/i,
  );
  assert.match(migrationNotes, /aplicada ao projeto remoto após autorização/i);
  assert.match(functionNotes, /trial-start/);
  assert.match(functionNotes, /license-validate/);
  assert.match(functionNotes, /create-checkout/);
  assert.match(functionNotes, /infinitepay-webhook/);
  assert.match(functionNotes, /account-delete/);
  assert.ok(migrationFiles.includes('20261127000000_device_licensing.sql'));
  assert.ok(migrationFiles.includes(initialMigrationFile));
  assert.ok(migrationFiles.includes(paymentMigrationFile));
  assert.ok(migrationFiles.includes('20261208000000_account_anonymization.sql'));
  assert.match(initialMigrationFile, /^\d{14}_initial_commercial_schema\.sql$/);
  assert.match(privilegeMigrationFile, /^\d{14}_restrict_is_admin_anon_execution\.sql$/);
  for (const table of ['customers', 'orders', 'licenses', 'devices', 'trials', 'admin_profiles']) {
    assert.match(migration, new RegExp(`CREATE TABLE public\\.${table} \\(`));
    assert.match(migration, new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`));
    assert.match(migration, new RegExp(`CREATE POLICY [^;]+ ON public\\.${table}`, 's'));
  }
  assert.match(migration, /SECURITY DEFINER\s+SET search_path = ''/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.is_admin\(\) TO authenticated;/);
  assert.match(migration, /REVOKE ALL PRIVILEGES ON TABLE[\s\S]+FROM anon, authenticated;/);
  assert.match(privilegeMigration, /^REVOKE EXECUTE ON FUNCTION public\.is_admin\(\) FROM anon;$/m);
  assert.match(paymentMigration, /CREATE TABLE public\.payment_orders/);
  assert.match(paymentMigration, /ALTER TABLE public\.payment_orders ENABLE ROW LEVEL SECURITY/);
  assert.match(paymentMigration, /auth\.uid\(\)\) = user_id/);
  assert.match(
    paymentMigration,
    /GRANT EXECUTE ON FUNCTION public\.fulfill_infinitepay_payment[\s\S]+TO service_role/,
  );
  assert.match(anonymizationMigration, /ON DELETE SET NULL/);
  assert.match(
    anonymizationMigration,
    /GRANT EXECUTE ON FUNCTION public\.anonymize_account_data\(uuid\) TO service_role/,
  );
  assert.match(accountDeleteFunction, /auth\.getUser\(tokenMatch\[1\]\)/);
  assert.match(accountDeleteFunction, /rpc\('anonymize_account_data'/);
  assert.match(accountDeleteFunction, /auth\.admin\.deleteUser\(data\.user\.id\)/);
  assert.match(migration, /GRANT SELECT ON TABLE[\s\S]+TO authenticated;/);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE[\s\S]+TO service_role;/);
  assert.doesNotMatch(migration, /(?:CREATE|GRANT)[\s\S]*?\bTO anon\b/);
  assert.doesNotMatch(migration, /GRANT (?:INSERT|UPDATE|DELETE|ALL)[^;]* TO authenticated;/);
  assert.deepEqual(functionFiles.sort(), [
    '_shared',
    'account-delete',
    'create-checkout',
    'device-remove',
    'infinitepay-webhook',
    'license-validate',
    'trial-start',
    'trial-status',
  ]);

  for (const relativePath of [
    'client/index.html',
    'docs/index.html',
    'docs/auth-callback.js',
    'main.js',
    'server.cjs',
  ]) {
    const source = fs.readFileSync(path.join(root, relativePath), 'utf8');
    assert.doesNotMatch(source, /SUPABASE_SECRET_KEY/);
  }
});
