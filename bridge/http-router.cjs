'use strict';

const fs = require('node:fs');
const path = require('node:path');
const QRCode = require('qrcode');
const { parseRequestTarget } = require('../server-utils.cjs');
const {
  safeEqual,
  isLoopbackRequest,
  isSameOriginLocalAdminRequest,
  hasLocalHostHeader,
  hasSameOriginHost,
} = require('./auth.cjs');
const defaultSupabaseClient = require('./supabase-client.cjs');
const { isNetworkFailure } = require('./entitlement-service.cjs');
const {
  createAttemptLimiter,
  createLoginAttemptLimiter,
  requestAddress,
  rateLimitMessage,
} = require('./rate-limiter.cjs');

const MAX_REQUEST_BODY_BYTES = 16 * 1024;
const TOKEN_ROTATION_HEADER = 'x-faderdeck-admin';
const TOKEN_ROTATION_HEADER_VALUE = 'rotate-token';
const ENTITLEMENT_REQUIRED = 'ENTITLEMENT_REQUIRED';
const PASSWORD_REQUIREMENTS = 'A senha deve ter pelo menos 8 caracteres, com letras e números.';

function isValidNewPassword(password) {
  return (
    typeof password === 'string' &&
    password.length >= 8 &&
    /[a-zA-Z]/.test(password) &&
    /[0-9]/.test(password)
  );
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  });
  response.end(JSON.stringify(payload));
}

function sendRateLimit(response, result) {
  response.setHeader('Retry-After', String(result.retryAfter));
  return sendJson(response, 429, {
    code: 'RATE_LIMITED',
    error: rateLimitMessage(result.retryAfter, result.busy),
  });
}

function signupErrorResponse(error) {
  const code = typeof error?.code === 'string' ? error.code.toLowerCase() : '';
  const message = typeof error?.message === 'string' ? error.message.toLowerCase() : '';
  const status = Number.isInteger(error?.status) ? error.status : null;
  if (code === 'user_already_exists' || /already registered|user already exists/.test(message)) {
    return {
      status: 409,
      code: 'USER_ALREADY_EXISTS',
      error: 'Este e-mail já possui uma conta cadastrada. Use a aba Entrar para acessar.',
    };
  }
  if (
    status === 429 ||
    code === 'over_email_send_rate_limit' ||
    /rate limit|error sending.*email|error sending.*mail/.test(message)
  ) {
    return {
      status: status === 429 ? 429 : 502,
      code: 'EMAIL_SEND_FAILED',
      error:
        'Não foi possível enviar o e-mail de confirmação agora. Aguarde alguns instantes e tente novamente.',
    };
  }
  if (code === 'weak_password' || /weak password|password should be/.test(message)) {
    return {
      status: 400,
      code: 'WEAK_PASSWORD',
      error: PASSWORD_REQUIREMENTS,
    };
  }
  if (code === 'email_address_invalid' || /invalid email|email address.*invalid/.test(message)) {
    return { status: 400, code: 'INVALID_EMAIL', error: 'Informe um endereço de e-mail válido.' };
  }
  if (isNetworkFailure(error) || error?.name === 'AuthRetryableFetchError') {
    return {
      status: 503,
      code: 'AUTH_NETWORK_ERROR',
      error:
        'Sem conexão com a internet para criar sua conta. Verifique sua rede e tente novamente.',
    };
  }
  return {
    status: status && status >= 400 && status < 500 ? 400 : 502,
    code: 'SIGNUP_FAILED',
    error:
      'Não foi possível concluir o cadastro. Tente novamente ou entre em contato com o suporte.',
  };
}

function logSignupError(error) {
  const code =
    typeof error?.code === 'string' && /^[a-z0-9_]{1,80}$/i.test(error.code)
      ? error.code
      : 'unknown';
  const name =
    typeof error?.name === 'string' && /^[a-z0-9_]{1,80}$/i.test(error.name) ? error.name : 'Error';
  const message = typeof error?.message === 'string' ? error.message : '';
  const diagnostic = /database error saving new user/i.test(message)
    ? 'Database error saving new user'
    : /error sending.*(?:email|mail)/i.test(message)
      ? 'Error sending confirmation email'
      : null;
  console.error('Falha no Supabase Auth:', {
    code,
    name,
    status: error?.status ?? null,
    diagnostic,
  });
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    request.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_REQUEST_BODY_BYTES) {
        settled = true;
        const error = new Error('Corpo da requisição excede o limite de 16 KB.');
        error.statusCode = 413;
        reject(error);
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      if (totalBytes === 0) {
        settled = true;
        resolve({});
        return;
      }
      try {
        settled = true;
        resolve(JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8')));
      } catch {
        settled = true;
        const error = new Error('JSON inválido.');
        error.statusCode = 400;
        reject(error);
      }
    });
    request.on('aborted', () => {
      if (settled) return;
      settled = true;
      const error = new Error('A requisição foi interrompida.');
      error.statusCode = 400;
      reject(error);
    });
    request.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return (
    {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.mp4': 'video/mp4',
      '.webmanifest': 'application/manifest+json',
      '.json': 'application/json; charset=utf-8',
      '.woff2': 'font/woff2',
      '.woff': 'font/woff',
      '.ico': 'image/x-icon',
    }[ext] || 'application/octet-stream'
  );
}

function maskEmail(email) {
  if (typeof email !== 'string') return null;
  const separator = email.lastIndexOf('@');
  if (separator <= 0 || separator === email.length - 1) return null;
  const localPart = email.slice(0, separator);
  const domain = email.slice(separator + 1);
  const lastDot = domain.lastIndexOf('.');
  const visibleDomain = lastDot > 0 ? domain.slice(0, lastDot) : domain;
  const suffix = lastDot > 0 ? domain.slice(lastDot) : '';
  return `${localPart[0]}***@${visibleDomain[0]}***${suffix}`;
}

function safeEntitlement(entitlement) {
  return {
    allowed: entitlement?.allowed === true,
    kind: ['license', 'trial', 'none'].includes(entitlement?.kind) ? entitlement.kind : 'none',
    expires_at: typeof entitlement?.expires_at === 'string' ? entitlement.expires_at : null,
    server_time: typeof entitlement?.server_time === 'string' ? entitlement.server_time : null,
    offline_grace_until:
      typeof entitlement?.offline_grace_until === 'string' ? entitlement.offline_grace_until : null,
    ...(typeof entitlement?.plan_code === 'string' ? { plan_code: entitlement.plan_code } : {}),
    ...(Number.isInteger(entitlement?.max_devices) ? { max_devices: entitlement.max_devices } : {}),
    ...(typeof entitlement?.code === 'string' ? { code: entitlement.code } : {}),
    ...(typeof entitlement?.reason === 'string' ? { reason: entitlement.reason } : {}),
    ...(entitlement?.offline === true ? { offline: true } : {}),
    ...(typeof entitlement?.message === 'string' ? { message: entitlement.message } : {}),
    ...(Array.isArray(entitlement?.devices)
      ? {
          devices: entitlement.devices.map((device) => ({
            machineId: device.machineId,
            name: device.name,
            last_seen_at: device.last_seen_at,
            ...(typeof device.transfer_available_at === 'string'
              ? { transfer_available_at: device.transfer_available_at }
              : {}),
          })),
        }
      : {}),
  };
}

function isVersionOutdated(current, minimum) {
  const parse = (value) => {
    if (typeof value !== 'string') return null;
    const match = value.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] || ''] : null;
  };
  const actual = parse(current);
  const required = parse(minimum);
  if (!actual || !required) return false;
  for (let index = 0; index < 3; index += 1) {
    if (actual[index] !== required[index]) return actual[index] < required[index];
  }
  return Boolean(actual[3]) && !required[3];
}

function createHttpHandler({
  clientDir,
  getPort,
  getLanPort,
  getToken,
  getPairedDevices = () => null,
  onPairedDeviceRevoked = () => {},
  getLayout,
  setLayout,
  setLayoutInitialized,
  getMidiManager,
  onPortsSelected = async () => {},
  getConnectionStatus,
  networkAddresses,
  rotateToken,
  persistLayout,
  broadcast,
  entitlementService,
  accountHistory,
  activateOperationalBridge,
  supabaseClient = defaultSupabaseClient,
  updateChecker = { checkForUpdate: async () => null },
  loginLimiter = createLoginAttemptLimiter(),
  pairingLimiter = createAttemptLimiter(),
}) {
  const activeEntitlementService = entitlementService ?? {
    async getEntitlement() {
      return { allowed: false };
    },
  };

  async function getAccountStatus({ onlineOnly = false } = {}) {
    const supabaseConfigured = supabaseClient.isSupabaseConfigured();
    let session;
    let offlineEntitlement;
    let minSupportedVersion = null;
    if (supabaseConfigured) {
      try {
        minSupportedVersion = await supabaseClient.getMinimumSupportedVersion();
      } catch {}
      try {
        session = await supabaseClient.getCurrentSession();
      } catch (error) {
        if (onlineOnly || !isNetworkFailure(error)) throw error;
        offlineEntitlement = await activeEntitlementService.getEntitlement();
        session = activeEntitlementService.getOfflineSession?.();
      }
    }

    if (session) await accountHistory?.record();
    if (!session && !offlineEntitlement) await activeEntitlementService.clearCache?.();
    const entitlement = offlineEntitlement
      ? safeEntitlement(offlineEntitlement)
      : session
        ? safeEntitlement(await activeEntitlementService.getEntitlement({ onlineOnly }))
        : safeEntitlement(null);
    let trialStatus = null;

    if (
      session &&
      !offlineEntitlement &&
      !entitlement.offline &&
      !(entitlement.allowed && entitlement.kind === 'license')
    ) {
      try {
        trialStatus = await supabaseClient.invokeEdgeFunction('trial-status');
      } catch {
        console.warn('Não foi possível atualizar o estado do trial.');
      }
    }

    const trialAvailable = Boolean(
      session &&
      trialStatus &&
      !trialStatus.trial &&
      entitlement.kind !== 'license' &&
      !entitlement.reason &&
      entitlement.code !== 'APP_OUTDATED',
    );

    return {
      session: {
        authenticated: Boolean(session),
        email: session ? maskEmail(session.user?.email) : null,
      },
      has_logged_in_before: (await accountHistory?.hasLoggedInBefore()) ?? false,
      entitlement,
      app_outdated:
        entitlement.code === 'APP_OUTDATED' ||
        isVersionOutdated(supabaseClient.getAppVersion?.(), minSupportedVersion),
      min_supported_version: minSupportedVersion ?? entitlement.min_version ?? null,
      current_version: supabaseClient.getAppVersion?.() ?? null,
      supabase_configured: supabaseConfigured,
      trial_available: trialAvailable,
      trial_expired:
        !(entitlement.allowed && entitlement.kind === 'license') &&
        (trialStatus?.expired === true || entitlement.code === 'TRIAL_EXPIRED'),
    };
  }

  async function activateTrialIfAvailable() {
    const status = await getAccountStatus();
    if (!status.trial_available) return status;

    try {
      await activeEntitlementService.startTrial();
    } catch (error) {
      await activeEntitlementService.clearCache?.();
      console.error('Não foi possível iniciar o trial após autenticar.');
      throw error;
    }

    return getAccountStatus();
  }

  async function requireEntitlement(response) {
    let entitlement;
    try {
      entitlement = await activeEntitlementService.getEntitlement();
    } catch {
      console.error('Não foi possível validar o entitlement antes do acesso MIDI.');
    }
    if (entitlement?.allowed === true) return true;

    sendJson(response, 403, {
      code: entitlement?.code === 'DEVICE_LIMIT_REACHED' ? entitlement.code : ENTITLEMENT_REQUIRED,
      error:
        entitlement?.message ||
        'É necessária uma licença ativa ou um teste gratuito válido para usar MIDI.',
    });
    return false;
  }

  return async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    let requestUrl;
    let pathname;
    try {
      ({ url: requestUrl, pathname } = parseRequestTarget(
        request.url || '/',
        request.headers.host || 'localhost',
      ));
    } catch {
      return sendJson(response, 400, { error: 'Requisição inválida.' });
    }

    try {
      const deviceId = requestUrl.searchParams.get('deviceId') || '';
      const deviceStore = getPairedDevices();
      const deviceRoute = deviceId && ['/api/device/challenge', '/api/auth'].includes(pathname);
      if (
        pathname.startsWith('/api/') &&
        !hasSameOriginHost(request, (origin) =>
          deviceRoute ? deviceStore?.allowsOrigin(deviceId, origin) : false,
        )
      ) {
        return sendJson(response, 403, { error: 'Origem ou endereço da ponte não autorizado.' });
      }
      if (deviceRoute && request.headers.origin) {
        response.setHeader('Access-Control-Allow-Origin', request.headers.origin);
        response.setHeader('Vary', 'Origin');
      }
      if (pathname === '/api/bridge-config.js') {
        if (request.method !== 'GET')
          return sendJson(response, 405, { error: 'Método não permitido.' });
        response.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
          'X-Content-Type-Options': 'nosniff',
        });
        response.end(`window.__fdLanBridge = ${request.socket.localPort === getLanPort()};`);
        return;
      }
      if (
        (pathname === '/bridge' ||
          pathname === '/bridge/' ||
          pathname.startsWith('/api/ports') ||
          pathname === '/api/status' ||
          pathname === '/api/pairing' ||
          pathname === '/api/token/regenerate' ||
          pathname.startsWith('/api/devices') ||
          pathname.startsWith('/api/account/')) &&
        !isLoopbackRequest(request)
      ) {
        return sendJson(response, 403, {
          error: 'Abra a administração no próprio computador em http://127.0.0.1:8787/bridge.',
        });
      }
      if (pathname === '/api/device/pair') {
        if (request.method !== 'POST')
          return sendJson(response, 405, { error: 'Método não permitido.' });
        const address = requestAddress(request);
        const limit = pairingLimiter.check(address);
        if (!limit.allowed) return sendRateLimit(response, limit);
        const body = await readBody(request);
        if (!body || typeof body !== 'object' || Array.isArray(body))
          return sendJson(response, 400, { error: 'Dados de pareamento inválidos.' });
        if (!safeEqual(typeof body.token === 'string' ? body.token : '', getToken())) {
          const failure = pairingLimiter.fail(address);
          if (!failure.allowed) return sendRateLimit(response, failure);
          return sendJson(response, 401, { error: 'Código de pareamento inválido.' });
        }
        if (
          !deviceStore ||
          typeof body.deviceId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            body.deviceId,
          )
        )
          return sendJson(response, 400, { error: 'Identificador de dispositivo inválido.' });
        const origin = request.headers.origin || `http://${request.headers.host}`;
        const secret = deviceStore.register(body.deviceId, origin);
        pairingLimiter.succeed(address);
        return sendJson(response, 200, { secret });
      }
      if (pathname === '/api/device/challenge') {
        if (request.method !== 'GET')
          return sendJson(response, 405, { error: 'Método não permitido.' });
        const origin = request.headers.origin || `http://${request.headers.host}`;
        const challenge = deviceStore?.challenge(
          deviceId,
          origin,
          requestUrl.searchParams.get('clientNonce') || '',
        );
        if (!challenge) return sendJson(response, 401, { error: 'Dispositivo não autorizado.' });
        return sendJson(response, 200, challenge);
      }
      if (pathname === '/api/auth') {
        if (request.method === 'OPTIONS') {
          response.writeHead(204);
          response.end();
          return;
        }
        if (request.method !== 'GET' && request.method !== 'POST')
          return sendJson(response, 405, { error: 'Método não permitido.' });
        const trustedLocalPanel =
          !request.socket.encrypted &&
          isLoopbackRequest(request) &&
          isSameOriginLocalAdminRequest(request, getPort());
        if (deviceId || !trustedLocalPanel) {
          const address = requestAddress(request);
          const limit = pairingLimiter.check(address);
          if (!limit.allowed) return sendRateLimit(response, limit);
          const origin = request.headers.origin || `http://${request.headers.host}`;
          const allowed = deviceId
            ? deviceStore?.verify(
                deviceId,
                origin,
                requestUrl.searchParams.get('nonce') || '',
                requestUrl.searchParams.get('proof') || '',
                'auth',
              )
            : safeEqual(requestUrl.searchParams.get('token') || '', getToken());
          if (!allowed) {
            const failure = pairingLimiter.fail(address);
            if (!failure.allowed) return sendRateLimit(response, failure);
            return sendJson(response, 401, { error: 'Código de pareamento inválido.' });
          }
          pairingLimiter.succeed(address);
        }
        return sendJson(response, 200, {
          authorized: true,
          ...(trustedLocalPanel && !deviceId && request.method === 'POST'
            ? { token: getToken() }
            : {}),
          ...(deviceId
            ? {
                wsNonce: deviceStore.issue(
                  deviceId,
                  request.headers.origin || `http://${request.headers.host}`,
                  'ws',
                ),
                endpoints: networkAddresses().map((entry) => ({
                  address: entry.address,
                  type: entry.type,
                  port: getLanPort(),
                })),
              }
            : {}),
        });
      }
      if (
        (pathname.startsWith('/api/account/') ||
          pathname.startsWith('/api/ports') ||
          pathname === '/api/status' ||
          pathname === '/api/pairing' ||
          pathname === '/api/token/regenerate' ||
          pathname.startsWith('/api/devices') ||
          pathname === '/api/app/update-status') &&
        !safeEqual(String(request.headers['x-faderdeck-token'] || ''), getToken())
      ) {
        return sendJson(response, 401, { error: 'Código de pareamento inválido.' });
      }
      if (pathname === '/api/account/status') {
        if (request.method !== 'GET')
          return sendJson(response, 405, { error: 'Método não permitido.' });
        return sendJson(response, 200, await getAccountStatus());
      }
      if (pathname === '/api/app/update-status') {
        if (request.method !== 'GET')
          return sendJson(response, 405, { error: 'Método não permitido.' });
        let updateStatus;
        try {
          updateStatus = await updateChecker.checkForUpdate({ force: true });
        } catch {
          updateStatus = null;
        }
        return sendJson(response, 200, {
          currentVersion: updateStatus?.currentVersion ?? null,
          latestVersion: updateStatus?.latestVersion ?? null,
          updateAvailable: updateStatus?.updateAvailable === true,
          mandatory: updateStatus?.mandatory === true,
          releaseNotes: updateStatus?.releaseNotes ?? '',
          downloadUrl: updateStatus?.downloadUrl ?? null,
          releaseUrl: updateStatus?.releaseUrl ?? null,
        });
      }
      if (
        pathname === '/api/account/login' ||
        pathname === '/api/account/signup' ||
        pathname === '/api/account/signup/resend' ||
        pathname === '/api/account/reset-password' ||
        pathname === '/api/account/password-reset' ||
        pathname === '/api/account/reset-password/verify' ||
        pathname === '/api/account/reset-password/confirm' ||
        pathname === '/api/account/devices/remove' ||
        pathname === '/api/account/devices/activate' ||
        pathname === '/api/account/devices/transfer' ||
        pathname === '/api/account/checkout' ||
        pathname === '/api/account/payment/reconcile' ||
        pathname === '/api/account/trial/start' ||
        pathname === '/api/account/logout'
      ) {
        if (request.method !== 'POST')
          return sendJson(response, 405, { error: 'Método não permitido.' });
        if (!isSameOriginLocalAdminRequest(request, getPort())) {
          return sendJson(response, 403, {
            error: 'Ação permitida somente nesta interface local.',
          });
        }
        const supabaseConfigured = supabaseClient.isSupabaseConfigured();
        if (!supabaseConfigured && pathname !== '/api/account/logout') {
          return sendJson(response, 503, {
            code: 'SUPABASE_NOT_CONFIGURED',
            error: 'A autenticação comercial ainda não está configurada neste ambiente.',
          });
        }

        if (pathname === '/api/account/devices/remove') {
          const session = await supabaseClient.getCurrentSession();
          if (!session) {
            return sendJson(response, 401, {
              code: 'AUTHENTICATION_REQUIRED',
              error: 'Entre na sua conta antes de remover um dispositivo.',
            });
          }

          const body = await readBody(request);
          if (
            !body ||
            typeof body.machineId !== 'string' ||
            !/^[0-9a-f]{64}$/.test(body.machineId)
          ) {
            return sendJson(response, 400, { error: 'Identificador de dispositivo inválido.' });
          }
          await supabaseClient.invokeEdgeFunction('device-remove', { machineId: body.machineId });
          await activeEntitlementService.clearCache?.();
          return sendJson(response, 200, await getAccountStatus());
        }

        if (pathname === '/api/account/devices/activate') {
          const session = await supabaseClient.getCurrentSession();
          if (!session) {
            return sendJson(response, 401, {
              code: 'AUTHENTICATION_REQUIRED',
              error: 'Entre na sua conta antes de reativar este dispositivo.',
            });
          }

          await activeEntitlementService.reactivateDevice();
          return sendJson(response, 200, await getAccountStatus());
        }

        if (pathname === '/api/account/devices/transfer') {
          const session = await supabaseClient.getCurrentSession();
          if (!session) {
            return sendJson(response, 401, {
              code: 'AUTHENTICATION_REQUIRED',
              error: 'Entre na sua conta antes de transferir um dispositivo.',
            });
          }
          const body = await readBody(request);
          if (
            !body ||
            typeof body.machineId !== 'string' ||
            !/^[0-9a-f]{64}$/.test(body.machineId) ||
            body.confirmTransfer !== true
          ) {
            return sendJson(response, 400, { error: 'Confirme a transferência do dispositivo.' });
          }
          const entitlement = await activeEntitlementService.transferDevice(body.machineId);
          if (!entitlement.allowed) {
            return sendJson(response, 409, {
              error: entitlement.message || 'Não foi possível transferir o dispositivo.',
            });
          }
          if (
            activateOperationalBridge &&
            !(await activateOperationalBridge({ onlineOnly: true }))
          ) {
            return sendJson(response, 503, {
              error: 'Dispositivo transferido, mas não foi possível iniciar a ponte MIDI.',
            });
          }
          return sendJson(response, 200, await getAccountStatus());
        }

        if (pathname === '/api/account/checkout') {
          const session = await supabaseClient.getCurrentSession();
          if (!session) {
            return sendJson(response, 401, {
              code: 'AUTHENTICATION_REQUIRED',
              error: 'Entre na sua conta antes de iniciar o checkout.',
            });
          }
          const body = await readBody(request);
          if (
            !body ||
            typeof body !== 'object' ||
            Array.isArray(body) ||
            !['solo', 'multi'].includes(body.plan_type)
          ) {
            return sendJson(response, 400, { error: 'Escolha um plano Solo ou Multi.' });
          }
          try {
            const checkout = await supabaseClient.invokeEdgeFunction('create-checkout', {
              plan_type: body.plan_type,
            });
            return sendJson(response, 200, checkout);
          } catch (error) {
            const status = Number.isInteger(error?.status) ? error.status : 502;
            return sendJson(response, status, {
              code: error?.code || 'CHECKOUT_FAILED',
              error: error?.message || 'Não foi possível criar o link de pagamento.',
              ...(error?.minVersion ? { minVersion: error.minVersion } : {}),
            });
          }
        }

        if (pathname === '/api/account/payment/reconcile') {
          try {
            const session = await supabaseClient.getCurrentSession();
            if (!session) {
              return sendJson(response, 401, {
                code: 'AUTHENTICATION_REQUIRED',
                error: 'Entre na sua conta antes de verificar o pagamento.',
              });
            }
            let status = await getAccountStatus({ onlineOnly: true });
            if (status.entitlement.reason) {
              return sendJson(response, status.entitlement.code === 'APP_OUTDATED' ? 426 : 503, {
                code: status.entitlement.code || 'LICENSE_VALIDATION_FAILED',
                error: status.entitlement.message || 'Não foi possível verificar sua licença.',
              });
            }
            if (status.entitlement.kind !== 'license') {
              await supabaseClient.invokeEdgeFunction('create-checkout', { action: 'reconcile' });
              status = await getAccountStatus({ onlineOnly: true });
              if (status.entitlement.reason) {
                return sendJson(response, status.entitlement.code === 'APP_OUTDATED' ? 426 : 503, {
                  code: status.entitlement.code || 'LICENSE_VALIDATION_FAILED',
                  error: status.entitlement.message || 'Não foi possível verificar sua licença.',
                });
              }
            }
            if (status.entitlement.allowed && status.entitlement.kind === 'license') {
              if (
                activateOperationalBridge &&
                !(await activateOperationalBridge({ onlineOnly: true }))
              ) {
                return sendJson(response, 503, {
                  code: 'BRIDGE_ACTIVATION_FAILED',
                  error: 'Licença confirmada, mas não foi possível iniciar a ponte MIDI.',
                });
              }
            }
            return sendJson(response, 200, status);
          } catch (error) {
            const status = Number.isInteger(error?.status) ? error.status : 502;
            return sendJson(response, status, {
              code: error?.code || 'PAYMENT_VERIFICATION_FAILED',
              error: error?.message || 'Não foi possível verificar o pagamento.',
            });
          }
        }

        if (pathname === '/api/account/login') {
          const address = requestAddress(request);
          const limit = loginLimiter.begin(address);
          if (!limit.allowed) return sendRateLimit(response, limit);
          try {
            const body = await readBody(request);
            if (!body || typeof body !== 'object' || Array.isArray(body)) {
              return sendJson(response, 400, { error: 'O corpo deve ser um objeto JSON.' });
            }
            if (typeof body.email !== 'string' || typeof body.password !== 'string') {
              return sendJson(response, 400, { error: 'E-mail e senha são obrigatórios.' });
            }
            try {
              await supabaseClient.signInWithEmailAndPassword(
                body.email.trim(),
                body.password,
                body.remember !== false,
              );
              loginLimiter.succeed(address);
            } catch (error) {
              if (
                Number.isInteger(error.status) &&
                error.status >= 400 &&
                error.status < 500 &&
                error.status !== 429
              ) {
                const failure = loginLimiter.fail(address);
                if (!failure.allowed) return sendRateLimit(response, failure);
              }
              const code = typeof error.code === 'string' ? error.code.toLowerCase() : '';
              const unconfirmed =
                code === 'email_not_confirmed' ||
                /^email not confirmed$/i.test(error.message || '');
              const invalidCredentials = code === 'invalid_credentials';
              const isAuthError =
                Number.isInteger(error.status) && error.status >= 400 && error.status < 500;
              if (!isAuthError) console.error('Não foi possível consultar a autenticação.');
              return sendJson(response, error.status === 429 ? 429 : isAuthError ? 401 : 502, {
                code: unconfirmed
                  ? 'EMAIL_NOT_CONFIRMED'
                  : invalidCredentials
                    ? 'INVALID_CREDENTIALS'
                    : 'AUTHENTICATION_FAILED',
                error:
                  error.status === 429
                    ? 'Muitas tentativas. Aguarde antes de tentar novamente.'
                    : unconfirmed
                      ? 'Seu e-mail ainda não foi confirmado. Abra o e-mail mais recente enviado pelo FaderDeck e clique no link de ativação.'
                      : invalidCredentials
                        ? 'E-mail ou senha incorretos. Verifique os dados e tente novamente.'
                        : isAuthError
                          ? 'Não foi possível autenticar sua conta. Tente novamente.'
                          : 'Não foi possível conectar ao serviço de autenticação. Tente novamente.',
              });
            }
            await accountHistory?.record();
            let status;
            try {
              status = await activateTrialIfAvailable();
            } catch {
              return sendJson(response, 502, {
                code: 'TRIAL_ACTIVATION_FAILED',
                error:
                  'Sua conta foi autenticada, mas não foi possível iniciar o teste grátis. Tente novamente.',
              });
            }
            try {
              if (
                status.entitlement.allowed &&
                activateOperationalBridge &&
                !(await activateOperationalBridge())
              ) {
                return sendJson(response, 503, {
                  code: 'BRIDGE_ACTIVATION_FAILED',
                  error: 'Acesso confirmado, mas não foi possível iniciar a ponte MIDI.',
                });
              }
              return sendJson(response, 200, status);
            } catch {
              console.error('Não foi possível iniciar a ponte MIDI após autenticar.');
              return sendJson(response, 502, {
                code: 'BRIDGE_ACTIVATION_FAILED',
                error: 'Acesso confirmado, mas não foi possível iniciar a ponte MIDI.',
              });
            }
          } finally {
            loginLimiter.end(address);
          }
        }

        if (pathname === '/api/account/signup') {
          const body = await readBody(request);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return sendJson(response, 400, { error: 'O corpo deve ser um objeto JSON.' });
          }
          if (
            typeof body.email !== 'string' ||
            !body.email.trim() ||
            typeof body.password !== 'string' ||
            !body.password
          ) {
            return sendJson(response, 400, { error: 'E-mail e senha são obrigatórios.' });
          }
          if (!isValidNewPassword(body.password)) {
            return sendJson(response, 400, {
              code: 'WEAK_PASSWORD',
              error: PASSWORD_REQUIREMENTS,
            });
          }

          let signup;
          try {
            signup = await supabaseClient.signUpWithEmailAndPassword(
              body.email.trim(),
              body.password,
            );
          } catch (error) {
            logSignupError(error);
            const result = signupErrorResponse(error);
            return sendJson(response, result.status, { code: result.code, error: result.error });
          }

          await accountHistory?.record();
          if (signup?.session) {
            try {
              await activeEntitlementService.startTrial();
            } catch {
              await activeEntitlementService.clearCache?.();
              console.error('Conta criada, mas não foi possível iniciar o trial.');
              return sendJson(response, 502, {
                code: 'TRIAL_ACTIVATION_FAILED',
                error:
                  'Sua conta foi criada, mas não foi possível iniciar o teste grátis. Entre novamente e tente iniciar o teste.',
              });
            }
          }

          const status = signup?.session
            ? await getAccountStatus()
            : {
                session: { authenticated: false, email: null },
                entitlement: safeEntitlement(null),
                supabase_configured: true,
                trial_available: false,
                has_logged_in_before: true,
              };
          return sendJson(response, 200, {
            ...status,
            confirmation_required: !signup?.session,
            message: signup?.session
              ? null
              : 'Enviamos um link de confirmação para o seu e-mail. Confirme o cadastro antes de entrar.',
          });
        }

        if (pathname === '/api/account/signup/resend') {
          const body = await readBody(request);
          if (!body || typeof body.email !== 'string' || !body.email.trim()) {
            return sendJson(response, 400, { error: 'Informe um e-mail válido.' });
          }
          try {
            await supabaseClient.resendSignupConfirmation(body.email.trim());
          } catch (error) {
            logSignupError(error);
            const result = signupErrorResponse(error);
            return sendJson(response, result.status, { code: result.code, error: result.error });
          }
          return sendJson(response, 200, {
            message: 'Se o cadastro estiver pendente, enviaremos um novo link de confirmação.',
          });
        }

        if (
          pathname === '/api/account/reset-password' ||
          pathname === '/api/account/password-reset'
        ) {
          const body = await readBody(request);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return sendJson(response, 400, { error: 'O corpo deve ser um objeto JSON.' });
          }
          if (typeof body.email !== 'string' || !body.email.trim()) {
            return sendJson(response, 400, { error: 'Informe um e-mail válido.' });
          }
          try {
            await supabaseClient.resetPasswordForEmail(body.email.trim());
          } catch (error) {
            const upstreamStatus =
              Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
                ? error.status
                : 502;
            return sendJson(response, upstreamStatus, {
              code: error?.code || 'PASSWORD_RESET_FAILED',
              error:
                error?.message ||
                'Não foi possível solicitar a recuperação de senha. Tente novamente.',
              status: error?.status ?? null,
            });
          }
          return sendJson(response, 200, {
            sent: true,
            message: 'Se o e-mail estiver cadastrado, enviaremos um código de recuperação.',
          });
        }

        if (pathname === '/api/account/reset-password/verify') {
          const body = await readBody(request);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return sendJson(response, 400, { error: 'O corpo deve ser um objeto JSON.' });
          }
          if (typeof body.email !== 'string' || !body.email.trim()) {
            return sendJson(response, 400, { error: 'Informe um e-mail válido.' });
          }
          if (typeof body.code !== 'string' || !/^\d{6,8}$/.test(body.code)) {
            return sendJson(response, 400, {
              error: 'O código de verificação deve conter de 6 a 8 dígitos numéricos.',
            });
          }
          try {
            await supabaseClient.verifyOtp({
              email: body.email.trim(),
              token: body.code,
              type: 'recovery',
            });
          } catch (error) {
            const invalid = error.status === 400 || error.status === 401 || error.status === 403;
            return sendJson(response, invalid ? 401 : error.status === 429 ? 429 : 502, {
              code: invalid ? 'INVALID_CODE' : 'PASSWORD_VERIFY_FAILED',
              error: invalid
                ? 'Código inválido ou expirado. Verifique o e-mail e tente novamente.'
                : error.status === 429
                  ? 'Muitas tentativas. Aguarde antes de tentar novamente.'
                  : 'Não foi possível validar o código. Tente novamente.',
            });
          }
          return sendJson(response, 200, {
            verified: true,
            message: 'Código verificado com sucesso. Você pode agora definir uma nova senha.',
          });
        }

        if (pathname === '/api/account/reset-password/confirm') {
          const body = await readBody(request);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return sendJson(response, 400, { error: 'O corpo deve ser um objeto JSON.' });
          }
          if (!isValidNewPassword(body.password)) {
            return sendJson(response, 400, {
              error: PASSWORD_REQUIREMENTS,
            });
          }
          try {
            await supabaseClient.updateUser({ password: body.password });
            await supabaseClient.signOutRecovery();
          } catch (error) {
            return sendJson(response, error.status === 429 ? 429 : 400, {
              code: 'PASSWORD_UPDATE_FAILED',
              error: error?.message || 'Não foi possível atualizar a senha. Tente novamente.',
            });
          }
          return sendJson(response, 200, {
            updated: true,
            message: 'Senha alterada com sucesso! Entre com sua nova senha.',
          });
        }

        if (pathname === '/api/account/trial/start') {
          const session = await supabaseClient.getCurrentSession();
          if (!session) {
            return sendJson(response, 401, {
              code: 'AUTHENTICATION_REQUIRED',
              error: 'Entre na sua conta antes de iniciar o teste.',
            });
          }
          await activeEntitlementService.startTrial();
          return sendJson(response, 200, await getAccountStatus());
        }

        const [signOutResult, clearResult] = await Promise.allSettled([
          Promise.resolve().then(() => (supabaseConfigured ? supabaseClient.signOut() : undefined)),
          Promise.resolve().then(() => activeEntitlementService.clearCache?.()),
        ]);
        await activeEntitlementService.clearCache?.();
        if (signOutResult.status === 'rejected') throw signOutResult.reason;
        if (clearResult.status === 'rejected') throw clearResult.reason;
        return sendJson(response, 200, await getAccountStatus());
      }
      if (pathname === '/api/devices' || pathname === '/api/devices/revoke') {
        if (!isSameOriginLocalAdminRequest(request, getPort()))
          return sendJson(response, 403, { error: 'Gerencie os dispositivos no computador.' });
        if (!deviceStore) return sendJson(response, 503, { error: 'Pareamento indisponível.' });
        if (pathname === '/api/devices' && request.method === 'GET')
          return sendJson(response, 200, { devices: deviceStore.list() });
        if (pathname === '/api/devices/revoke' && request.method === 'POST') {
          const body = await readBody(request);
          if (!body || typeof body !== 'object' || !deviceStore.revoke(body.deviceId))
            return sendJson(response, 404, { error: 'Dispositivo não encontrado.' });
          onPairedDeviceRevoked(body.deviceId);
          return sendJson(response, 200, { revoked: true });
        }
        return sendJson(response, 405, { error: 'Método não permitido.' });
      }
      if (request.method === 'POST' && pathname === '/api/token/regenerate') {
        if (
          !isSameOriginLocalAdminRequest(request, getPort()) ||
          request.headers[TOKEN_ROTATION_HEADER] !== TOKEN_ROTATION_HEADER_VALUE
        ) {
          return sendJson(response, 403, {
            error:
              'A rotação do código só é permitida pela página /bridge aberta neste computador.',
          });
        }
        rotateToken();
        return sendJson(response, 200, { tokenUpdated: true });
      }
      if (request.method === 'GET' && pathname === '/api/pairing') {
        const originAllowed =
          request.headers.origin === undefined || isSameOriginLocalAdminRequest(request, getPort());
        if (
          !isLoopbackRequest(request) ||
          !hasLocalHostHeader(request, getPort()) ||
          !originAllowed
        )
          return sendJson(response, 403, {
            error: 'O pareamento só pode ser consultado neste computador.',
          });
        const addresses = networkAddresses();
        const requestedAddress = requestUrl.searchParams.get('address');
        const mode = requestUrl.searchParams.get('mode');
        if (mode && mode !== 'usb' && mode !== 'wifi')
          return sendJson(response, 400, { error: 'Modo de conexão inválido.' });
        const requestedType = mode === 'usb' ? 'usb' : mode === 'wifi' ? 'lan' : null;
        const selected = requestedAddress
          ? addresses.find(
              (item) =>
                item.address === requestedAddress &&
                (!requestedType || item.type === requestedType),
            )
          : mode === 'usb'
            ? addresses.find((item) => item.type === 'usb')
            : mode === 'wifi'
              ? addresses.find((item) => item.type === 'lan')
              : requestUrl.searchParams.get('prefer') === 'usb'
                ? addresses.find((item) => item.type === 'usb') || addresses[0]
                : addresses[0];
        if (requestedAddress && !selected)
          return sendJson(response, 409, {
            code: 'ADDRESS_UNAVAILABLE',
            error: 'O endereço selecionado não está mais disponível. Atualize as interfaces.',
          });
        const ip = selected?.address || '127.0.0.1';
        const port = getLanPort();
        const url = `http://${ip}:${port}/#bridgeToken=${encodeURIComponent(getToken())}`;
        const qr = await QRCode.toDataURL(url, {
          margin: 1,
          width: 280,
          color: { dark: '#13201f', light: '#ffffff' },
        });
        return sendJson(response, 200, {
          url,
          qr,
          ip,
          port,
          addresses: addresses.map((item) => ({
            address: item.address,
            interface: item.interface,
            type: item.type,
          })),
        });
      }
      if (request.method === 'GET' && pathname === '/api/status') {
        return sendJson(response, 200, getConnectionStatus());
      }
      if (request.method === 'GET' && pathname === '/api/ports') {
        const midiManager = getMidiManager();
        if (!midiManager)
          return sendJson(response, 503, { error: 'A ponte MIDI ainda não está disponível.' });
        const ports = midiManager.listPorts();
        return sendJson(response, 200, {
          ...ports,
          outputIndex: midiManager.selectedOutputIndex,
          inputIndex: midiManager.selectedInputIndex,
        });
      }
      if (pathname === '/api/layout' && request.method === 'GET') {
        if (
          !safeEqual(
            String(
              request.headers['x-faderdeck-token'] || requestUrl.searchParams.get('token') || '',
            ),
            getToken(),
          )
        )
          return sendJson(response, 401, { error: 'Código de pareamento inválido.' });
        return sendJson(response, 200, getLayout());
      }
      if (pathname === '/api/layout' && request.method === 'PUT') {
        const body = await readBody(request);
        if (
          !safeEqual(String(request.headers['x-faderdeck-token'] || body.token || ''), getToken())
        )
          return sendJson(response, 401, { error: 'Código de pareamento inválido.' });
        const currentLayout = getLayout();
        if (
          !body.layout ||
          !Array.isArray(body.layout.pages) ||
          body.layout.pages.length === 0 ||
          body.layout.pages.length > 100
        )
          return sendJson(response, 400, { error: 'Layout inválido.' });
        const nextLayout = {
          version: Math.max(currentLayout.version + 1, Number(body.layout.version) || 0),
          pages: body.layout.pages,
          activePageId: String(body.layout.activePageId || body.layout.pages[0]?.id || ''),
        };
        setLayout(nextLayout);
        setLayoutInitialized(true);
        await persistLayout();
        broadcast({ type: 'layout', layout: nextLayout });
        return sendJson(response, 200, nextLayout);
      }
      if (request.method === 'POST' && pathname === '/api/ports/select') {
        const body = await readBody(request);
        if (!(await requireEntitlement(response))) return;
        const midiManager = getMidiManager();
        if (!midiManager)
          return sendJson(response, 503, { error: 'A ponte MIDI ainda não está disponível.' });
        const selected = midiManager.selectPorts(Number(body.outputIndex), Number(body.inputIndex));
        await onPortsSelected();
        const ports = midiManager.listPorts();
        return sendJson(response, 200, {
          ...selected,
          outputName: ports.outputs.find((port) => port.index === selected.outputIndex)?.name || '',
          inputName: ports.inputs.find((port) => port.index === selected.inputIndex)?.name || '',
        });
      }
      if (request.method !== 'GET')
        return sendJson(response, 405, { error: 'Método não permitido.' });
      if (pathname === '/bridge' || pathname === '/bridge/') {
        const adminPage = path.join(clientDir, 'admin', 'index.html');
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
          'X-Content-Type-Options': 'nosniff',
        });
        response.end(fs.readFileSync(adminPage));
        return;
      }

      const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      let filePath = path.resolve(clientDir, relative);
      if (!filePath.startsWith(clientDir + path.sep) && filePath !== clientDir)
        return sendJson(response, 403, { error: 'Caminho inválido.' });
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        if (!path.extname(relative)) filePath = path.join(clientDir, 'index.html');
        else return sendJson(response, 404, { error: 'Arquivo não encontrado.' });
      }
      if (pathname === '/guia-midi-windows.html')
        response.setHeader('X-Frame-Options', 'SAMEORIGIN');
      response.writeHead(200, {
        'Content-Type': contentType(filePath),
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(filePath).pipe(response);
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
      if (statusCode >= 500) console.error('Falha ao tratar requisição.');
      if (!response.headersSent)
        sendJson(response, statusCode, {
          error: statusCode >= 500 ? 'Erro interno.' : error?.message || 'Requisição inválida.',
        });
      else response.destroy();
    }
  };
}

module.exports = { createHttpHandler, sendJson, readBody, contentType };
