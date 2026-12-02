'use strict';

const { createClient } = require('@supabase/supabase-js');
const fs = require('node:fs');
const path = require('node:path');

const EDGE_FUNCTIONS = new Set([
  'trial-start',
  'trial-status',
  'license-validate',
  'device-remove',
  'create-checkout',
]);
const PUBLIC_ENV_KEYS = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY'];
const AUTH_REDIRECT_URL = 'https://faderdeck.com.br';
let client;
let clientUrl;
let clientKey;
let recoveryClient;
let recoveryVerified = false;
let authStorage;
let rememberAuthSession = true;
const transientAuthStorage = createMemoryStorage();

function parseEnvValue(rawValue) {
  const value = rawValue.trim();
  const quote = value[0];
  if ((quote === '"' || quote === "'" || quote === '`') && value.endsWith(quote)) {
    return value
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\(["'`\\])/g, '$1');
  }
  return value.replace(/\s+#.*$/, '').trim();
}

function loadPublicSupabaseEnv({
  env = process.env,
  envFilePath = path.join(__dirname, '..', '.env'),
} = {}) {
  let contents;
  try {
    contents = fs.readFileSync(envFilePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const values = new Map();
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(
      /^\s*(?:export\s+)?(SUPABASE_URL|SUPABASE_PUBLISHABLE_KEY|SUPABASE_ANON_KEY)\s*=\s*(.*)$/,
    );
    if (match) values.set(match[1], parseEnvValue(match[2]));
  }

  const loadedKeys = [];
  for (const key of PUBLIC_ENV_KEYS) {
    if (env[key]?.trim()) continue;
    const value = values.get(key);
    if (!value) continue;
    env[key] = value;
    loadedKeys.push(key);
  }
  return loadedKeys;
}

loadPublicSupabaseEnv();

const generatedConfigPath = path.join(__dirname, 'runtime-config.generated.cjs');
const generatedConfig = fs.existsSync(generatedConfigPath) ? require(generatedConfigPath) : {};
const packageVersion = require('../package.json').version;
let appVersion = packageVersion;

function setAppVersion(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new TypeError('A versão do aplicativo é inválida.');
  }
  appVersion = version;
}

function isSupabaseConfigured(env = process.env) {
  const url = env.SUPABASE_URL || (env === process.env ? generatedConfig.url : '');
  const key =
    env.SUPABASE_ANON_KEY ||
    env.SUPABASE_PUBLISHABLE_KEY ||
    (env === process.env ? generatedConfig.anonKey : '');
  return Boolean(url?.trim() && key?.trim());
}

function createMemoryStorage() {
  const values = new Map();
  return {
    async getItem(key) {
      return values.get(key) ?? null;
    },
    async setItem(key, value) {
      values.set(key, value);
    },
    async removeItem(key) {
      values.delete(key);
    },
    async clear() {
      values.clear();
    },
  };
}

function getSupabaseClient() {
  const url = (process.env.SUPABASE_URL || generatedConfig.url)?.trim();
  const key = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    generatedConfig.anonKey
  )?.trim();

  if (!url || !key) return null;

  if (!client || url !== clientUrl || key !== clientKey) {
    client = createClient(url, key, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: false,
        persistSession: true,
        storage: authStorage
          ? {
              getItem: (key) =>
                (rememberAuthSession ? authStorage : transientAuthStorage).getItem(key),
              setItem: (key, value) =>
                (rememberAuthSession ? authStorage : transientAuthStorage).setItem(key, value),
              async removeItem(key) {
                await authStorage.removeItem(key);
                await transientAuthStorage.removeItem(key);
              },
            }
          : transientAuthStorage,
      },
    });
    clientUrl = url;
    clientKey = key;
  }

  return client;
}

function configureAuthStorage(storage) {
  if (client) throw new Error('Configure o armazenamento antes de iniciar o cliente Supabase.');
  authStorage = storage;
}

function requireSupabaseClient() {
  const configuredClient = getSupabaseClient();
  if (!configuredClient) {
    throw new Error('Supabase is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY.');
  }
  return configuredClient;
}

async function signInWithEmailAndPassword(email, password, remember = true) {
  const configuredClient = requireSupabaseClient();
  if (authStorage && !remember) await authStorage.removeItem(configuredClient.auth.storageKey);
  rememberAuthSession = remember;
  const { data, error } = await configuredClient.auth.signInWithPassword({
    email,
    password,
  });
  if (error) throw error;
  return data;
}

async function signUpWithEmailAndPassword(email, password) {
  rememberAuthSession = true;
  const { data, error } = await requireSupabaseClient().auth.signUp({
    email,
    password,
    options: { emailRedirectTo: AUTH_REDIRECT_URL },
  });
  if (error) throw error;
  if (!data?.user) {
    const invalidResponse = new Error('Signup response did not contain a user');
    invalidResponse.code = 'invalid_signup_response';
    throw invalidResponse;
  }
  if (Array.isArray(data.user?.identities) && data.user.identities.length === 0) {
    const duplicate = new Error('User already registered');
    duplicate.code = 'user_already_exists';
    duplicate.status = 409;
    throw duplicate;
  }
  return data;
}

async function resendSignupConfirmation(email) {
  const { data, error } = await requireSupabaseClient().auth.resend({
    type: 'signup',
    email,
    options: { emailRedirectTo: AUTH_REDIRECT_URL },
  });
  if (error) throw error;
  return data;
}

async function resetPasswordForEmail(email) {
  const { data, error } = await requireSupabaseClient().auth.resetPasswordForEmail(email);
  if (error) throw error;
  return data;
}

async function verifyOtp({ email, token, type = 'recovery' }) {
  const configuredClient = requireSupabaseClient();
  recoveryVerified = false;
  recoveryClient = createClient(configuredClient.supabaseUrl, configuredClient.supabaseKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: true,
      storage: createMemoryStorage(),
    },
  });
  const { data, error } = await recoveryClient.auth.verifyOtp({
    email,
    token,
    type,
  });
  if (error) throw error;
  if (!data.session) throw new Error('A verificação não retornou uma sessão de recuperação.');
  recoveryVerified = true;
  return data;
}

async function updateUser({ password }) {
  if (!recoveryVerified || !recoveryClient) {
    throw new Error('Valide um código de recuperação antes de alterar a senha.');
  }
  const { data, error } = await recoveryClient.auth.updateUser({ password });
  if (error) throw error;
  return data;
}

async function signOutRecovery() {
  if (!recoveryClient) return;
  const currentClient = recoveryClient;
  recoveryVerified = false;
  recoveryClient = null;
  const { error } = await currentClient.auth.signOut({ scope: 'local' });
  if (error) throw error;
}

async function signOut() {
  try {
    const { error } = await requireSupabaseClient().auth.signOut({ scope: 'local' });
    if (error) throw error;
  } finally {
    await authStorage?.clear?.();
    await transientAuthStorage.clear();
  }
}

async function getCurrentSession() {
  const { data, error } = await requireSupabaseClient().auth.getSession();
  if (error) throw error;
  return data.session;
}

async function getSavedSession() {
  if (!authStorage || !rememberAuthSession) return null;
  const saved = await authStorage.getItem(requireSupabaseClient().auth.storageKey);
  if (!saved) return null;
  let session;
  try {
    session = JSON.parse(saved);
  } catch (error) {
    throw new Error('A sessão salva está inválida.', { cause: error });
  }
  if (
    typeof session?.access_token !== 'string' ||
    !session.access_token ||
    typeof session.refresh_token !== 'string' ||
    !session.refresh_token ||
    typeof session.user?.id !== 'string' ||
    !session.user.id
  ) {
    throw new Error('A sessão salva está incompleta.');
  }
  return session;
}

async function refreshCurrentSession() {
  const { data, error } = await requireSupabaseClient().auth.refreshSession();
  if (error) throw error;
  return data.session;
}

async function invokeEdgeFunction(name, body = {}) {
  if (!EDGE_FUNCTIONS.has(name)) {
    throw new TypeError(`Unsupported Supabase Edge Function: ${name}`);
  }

  const configuredClient = requireSupabaseClient();
  const { data: sessionData, error: sessionError } = await configuredClient.auth.getSession();
  const session = sessionData?.session;
  if (sessionError) throw sessionError;
  if (!session?.access_token) {
    const error = new Error('Entre na sua conta antes de continuar.');
    error.status = 401;
    error.code = 'AUTHENTICATION_REQUIRED';
    throw error;
  }
  const { data: userData, error: userError } = await configuredClient.auth.getUser(
    session.access_token,
  );
  if (userError) throw userError;
  if (!userData?.user) {
    const error = new Error('A sessão da conta expirou. Entre novamente.');
    error.status = 401;
    error.code = 'AUTHENTICATION_REQUIRED';
    throw error;
  }

  const { data, error } = await configuredClient.functions.invoke(name, {
    body,
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      'x-app-version': appVersion,
    },
  });
  if (error) {
    const response = error.context;
    let payload = null;
    try {
      if (response && typeof response.clone === 'function') payload = await response.clone().json();
    } catch {}
    const status = Number.isInteger(response?.status) ? response.status : error.status;
    if (status === 426 || payload?.error === 'APP_OUTDATED') {
      const outdated = new Error(
        payload?.message || 'Esta versão do FaderDeck foi descontinuada. Atualize para continuar.',
      );
      outdated.status = 426;
      outdated.code = 'APP_OUTDATED';
      outdated.minVersion = payload?.minVersion;
      outdated.payload = payload;
      throw outdated;
    }
    if (status === 401) {
      const unauthorized = new Error('A sessão da conta expirou. Entre novamente.');
      unauthorized.status = 401;
      unauthorized.code = 'AUTHENTICATION_REQUIRED';
      throw unauthorized;
    }
    throw error;
  }
  return data;
}

async function getMinimumSupportedVersion() {
  const configuredClient = requireSupabaseClient();
  const { data, error } = await configuredClient
    .from('app_config')
    .select('value')
    .eq('key', 'min_supported_version')
    .maybeSingle();
  if (error) throw error;
  return typeof data?.value === 'string' ? data.value : null;
}

function getAppVersion() {
  return appVersion;
}

module.exports = {
  configureAuthStorage,
  setAppVersion,
  getCurrentSession,
  getSavedSession,
  getMinimumSupportedVersion,
  getAppVersion,
  refreshCurrentSession,
  shouldPersistSession: () => rememberAuthSession,
  getSupabaseClient,
  invokeEdgeFunction,
  isSupabaseConfigured,
  loadPublicSupabaseEnv,
  resendSignupConfirmation,
  resetPasswordForEmail,
  signInWithEmailAndPassword,
  signUpWithEmailAndPassword,
  signOut,
  signOutRecovery,
  updateUser,
  verifyOtp,
};
