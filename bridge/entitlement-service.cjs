'use strict';

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const { generateDeviceHash, getDeviceHash, getMachineName } = require('./machine-id.cjs');
const { getCurrentSession, invokeEdgeFunction } = require('./supabase-client.cjs');
const { createSerialQueue } = require('../server-utils.cjs');
const { verifyEntitlement } = require('./entitlement-signature.cjs');

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;
const MAX_GRACE_IN_MILLISECONDS = 7 * DAY_IN_MILLISECONDS;
const OFFLINE_CACHE_KEY = 'faderdeck-offline-entitlement-v2';
const OFFLINE_SIGNING_KEY = 'faderdeck-offline-signing-key-v1';

function deniedEntitlement(reason) {
  const message =
    reason === 'offline_clock_invalid'
      ? 'O relógio do sistema foi alterado. Conecte-se à internet para revalidar o acesso.'
      : reason === 'offline_unavailable'
        ? 'Conecte-se à internet para validar seu acesso neste computador.'
        : reason === 'session_unavailable'
          ? 'Não foi possível validar sua sessão. Verifique a conexão e tente novamente.'
          : reason === 'validation_superseded'
            ? 'A verificação foi interrompida por outra consulta. Tente novamente.'
            : reason === 'server_validation_failed' || reason === 'invalid_server_response'
              ? 'Não foi possível verificar sua licença no servidor. Tente novamente.'
              : undefined;
  return {
    allowed: false,
    kind: 'none',
    expires_at: null,
    server_time: null,
    offline_grace_until: null,
    ...(reason ? { reason } : {}),
    ...(message ? { message } : {}),
  };
}

function normalizeEntitlement(value, allowLegacyGrace = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.allowed !== 'boolean') return null;
  if (!['license', 'trial', 'none'].includes(value.kind)) return null;
  if (typeof value.server_time !== 'string' || !Number.isFinite(Date.parse(value.server_time))) {
    return null;
  }
  if (
    value.expires_at !== null &&
    (typeof value.expires_at !== 'string' || !Number.isFinite(Date.parse(value.expires_at)))
  ) {
    return null;
  }
  if (
    value.offline_grace_until !== null &&
    (typeof value.offline_grace_until !== 'string' ||
      !Number.isFinite(Date.parse(value.offline_grace_until)))
  ) {
    return null;
  }

  const serverTime = Date.parse(value.server_time);
  const graceUntil =
    value.offline_grace_until === null ? null : Date.parse(value.offline_grace_until);
  if (
    value.allowed &&
    (value.kind === 'none' ||
      graceUntil === null ||
      graceUntil <= serverTime ||
      (!allowLegacyGrace &&
        graceUntil >
          serverTime +
            (value.kind === 'trial' ? DAY_IN_MILLISECONDS : MAX_GRACE_IN_MILLISECONDS)) ||
      (value.kind === 'trial' && value.expires_at === null) ||
      (value.kind === 'license' && !['solo_30', 'multi_50'].includes(value.plan_code)))
  ) {
    return null;
  }

  return {
    allowed: value.allowed,
    kind: value.kind,
    expires_at: value.expires_at,
    server_time: value.server_time,
    offline_grace_until: value.offline_grace_until,
    ...(typeof value.plan_code === 'string' ? { plan_code: value.plan_code } : {}),
    ...(Number.isInteger(value.max_devices) ? { max_devices: value.max_devices } : {}),
    ...(typeof value.code === 'string' ? { code: value.code } : {}),
    ...(typeof value.message === 'string' ? { message: value.message } : {}),
    ...(typeof value.transfer_available_at === 'string' &&
    Number.isFinite(Date.parse(value.transfer_available_at))
      ? { transfer_available_at: value.transfer_available_at }
      : {}),
    ...(Array.isArray(value.devices)
      ? {
          devices: value.devices.filter(
            (device) =>
              device &&
              typeof device === 'object' &&
              typeof device.machineId === 'string' &&
              /^[0-9a-f]{64}$/.test(device.machineId) &&
              (device.name === null || typeof device.name === 'string'),
          ),
        }
      : {}),
  };
}

function isNetworkFailure(error) {
  const networkErrorCodes = new Set([
    'ECONNABORTED',
    'ECONNREFUSED',
    'ECONNRESET',
    'EHOSTUNREACH',
    'ENETDOWN',
    'ENETUNREACH',
    'ENOTFOUND',
    'ETIMEDOUT',
  ]);
  let current = error;

  while (current && typeof current === 'object') {
    if (
      current.name === 'FunctionsFetchError' ||
      current.name === 'AuthRetryableFetchError' ||
      networkErrorCodes.has(current.code)
    ) {
      return true;
    }
    current = current.cause;
  }

  return false;
}

function createEntitlementService({
  getSession = getCurrentSession,
  validateLicense = (body) => invokeEdgeFunction('license-validate', body),
  startTrial = (body) => invokeEdgeFunction('trial-start', body),
  getDeviceHash: resolveDeviceHash = getDeviceHash,
  getMachineName: resolveMachineName = getMachineName,
  monotonicNow = () => Number(process.hrtime.bigint()) / 1e6,
  wallNow = Date.now,
  storage,
  shouldPersistSession = () => true,
  refreshSession,
  getSavedSession,
  verificationKey,
} = {}) {
  let cached = null;
  let deviceHash;
  let deviceLabel;
  let validationSequence = 0;
  let cacheGeneration = 0;
  let sessionRefreshed = false;

  async function getSigningKey(create = false) {
    let key = await storage.getItem(OFFLINE_SIGNING_KEY);
    if (key === null && create) {
      key = randomBytes(32).toString('hex');
      await storage.setItem(OFFLINE_SIGNING_KEY, key);
    }
    if (key !== null && !/^[0-9a-f]{64}$/.test(key))
      throw new Error('Chave de integridade offline inválida.');
    return key;
  }

  function snapshotSignature(snapshot, key) {
    return createHmac('sha256', Buffer.from(key, 'hex'))
      .update(JSON.stringify(snapshot))
      .digest('hex');
  }

  async function removeOfflineCache() {
    await storage.removeItem(OFFLINE_CACHE_KEY);
    await storage.removeItem(OFFLINE_SIGNING_KEY);
  }

  async function restoreOfflineCache(expectedUserId) {
    if (cached) return;
    if (!storage || !shouldPersistSession()) return;
    const generation = cacheGeneration;
    let snapshot;
    try {
      if (getSavedSession) {
        const savedSession = await getSavedSession();
        if (!savedSession?.user?.id) return;
        if (expectedUserId && savedSession.user.id !== expectedUserId) return;
        expectedUserId = savedSession.user.id;
      }
      const saved = await storage.getItem(OFFLINE_CACHE_KEY);
      if (!saved) return;
      snapshot = JSON.parse(saved);
      const { signature, ...contents } = snapshot;
      const key = await getSigningKey();
      if (
        (key &&
          (typeof signature !== 'string' ||
            !/^[0-9a-f]{64}$/.test(signature) ||
            !timingSafeEqual(
              Buffer.from(signature, 'hex'),
              Buffer.from(snapshotSignature(contents, key), 'hex'),
            ))) ||
        !key
      ) {
        await removeOfflineCache();
        console.error('A integridade do acesso offline não pôde ser verificada.');
        return;
      }
      if (expectedUserId && snapshot.userId !== expectedUserId) {
        await removeOfflineCache();
        return;
      }
      const signedPayload = snapshot.serverProof
        ? verifyEntitlement(snapshot.serverProof, {
            key: verificationKey,
            deviceId: resolveDeviceHash(),
            userId: snapshot.userId,
          })
        : null;
      const entitlement = normalizeEntitlement(snapshot.entitlement, !snapshot.serverProof);
      if (
        snapshot.serverProof &&
        (!signedPayload ||
          JSON.stringify(normalizeEntitlement(signedPayload)) !== JSON.stringify(entitlement))
      ) {
        await removeOfflineCache();
        console.error('A assinatura da licença offline é inválida.');
        return;
      }
      const now = wallNow();
      const requestStartedWall = Date.parse(snapshot.lastOnlineVerifiedAt);
      const lastSeen = Date.parse(snapshot.lastSeenClockAt);
      const elapsed = Math.max(0, now - requestStartedWall);
      const expectedStatus =
        entitlement?.kind === 'trial'
          ? 'trial'
          : entitlement?.plan_code === 'solo_30'
            ? 'solo'
            : 'multi';
      const expiredSnapshot =
        snapshot.licenseStatus === 'expired' &&
        entitlement?.expires_at !== null &&
        Date.parse(entitlement?.server_time) + elapsed >= Date.parse(entitlement?.expires_at);
      if (Number.isFinite(lastSeen) && now + 60000 < lastSeen) {
        await removeOfflineCache();
        return 'offline_clock_invalid';
      }
      if (
        !entitlement?.allowed ||
        typeof snapshot.userId !== 'string' ||
        !snapshot.userId ||
        snapshot.machineId !== resolveDeviceHash() ||
        (snapshot.licenseStatus !== expectedStatus && !expiredSnapshot) ||
        snapshot.trialExpiresAt !==
          (entitlement?.kind === 'trial' ? entitlement.expires_at : null) ||
        ![
          requestStartedWall +
            Date.parse(entitlement?.offline_grace_until) -
            Date.parse(entitlement?.server_time),
          requestStartedWall +
            Math.min(
              Date.parse(entitlement?.offline_grace_until) - Date.parse(entitlement?.server_time),
              entitlement?.kind === 'trial' ? DAY_IN_MILLISECONDS : MAX_GRACE_IN_MILLISECONDS,
            ),
        ].includes(Date.parse(snapshot.sessionValidUntil)) ||
        !Number.isFinite(requestStartedWall) ||
        !Number.isFinite(lastSeen) ||
        !Number.isFinite(elapsed) ||
        elapsed >= MAX_GRACE_IN_MILLISECONDS
      ) {
        await removeOfflineCache();
        return;
      }
      if (generation !== cacheGeneration) return;
      cached = {
        userId: snapshot.userId,
        email: typeof snapshot.email === 'string' ? snapshot.email : null,
        entitlement,
        serverProof: snapshot.serverProof ?? null,
        requestStartedAt: monotonicNow() - elapsed,
        requestStartedWall,
        lastSeen,
        expired: expiredSnapshot,
        serverTime: Date.parse(entitlement.server_time),
        graceUntil: Math.min(
          Date.parse(entitlement.offline_grace_until),
          Date.parse(entitlement.server_time) +
            (entitlement.kind === 'trial' ? DAY_IN_MILLISECONDS : MAX_GRACE_IN_MILLISECONDS),
        ),
        expiresAt: entitlement.expires_at === null ? null : Date.parse(entitlement.expires_at),
      };
      if (!key) await saveOfflineCache();
      if (generation !== cacheGeneration) {
        cached = null;
        await removeOfflineCache();
      }
    } catch {
      cached = null;
      console.error('Não foi possível restaurar o acesso offline.');
    }
  }

  function resolveOfflineEntitlement(userId) {
    if (!cached || cached.userId !== userId) return deniedEntitlement('offline_unavailable');
    if (!cached.entitlement.allowed) return cached.entitlement;

    let elapsed;
    try {
      const monotonicElapsed = monotonicNow() - cached.requestStartedAt;
      const wallElapsed = wallNow() - cached.requestStartedWall;
      if (monotonicElapsed < 0 || wallNow() + 60000 < cached.lastSeen)
        return deniedEntitlement('offline_clock_invalid');
      elapsed = Math.max(monotonicElapsed, wallElapsed, 0);
    } catch {
      return deniedEntitlement('offline_clock_unavailable');
    }

    if (!Number.isFinite(elapsed) || elapsed < 0) {
      return deniedEntitlement('offline_clock_invalid');
    }

    const estimatedServerTime = cached.serverTime + elapsed;
    if (cached.expiresAt !== null && estimatedServerTime >= cached.expiresAt) {
      return {
        ...cached.entitlement,
        allowed: false,
        code: cached.entitlement.kind === 'trial' ? 'TRIAL_EXPIRED' : 'LICENSE_EXPIRED',
        message: 'O período de acesso expirou. Conecte-se para verificar sua conta.',
      };
    }
    if (estimatedServerTime >= cached.graceUntil) {
      return {
        ...cached.entitlement,
        allowed: false,
        code: 'OFFLINE_REVALIDATION_REQUIRED',
        message: 'Conecte-se à internet para revalidar seu acesso.',
      };
    }
    return cached.entitlement;
  }

  async function saveOfflineCache() {
    if (!storage || !cached?.entitlement.allowed || !shouldPersistSession()) return;
    const entitlement = cached.entitlement;
    const snapshot = {
      userId: cached.userId,
      email: cached.email,
      machineId: deviceHash ?? resolveDeviceHash(),
      licenseStatus: cached.expired
        ? 'expired'
        : entitlement.kind === 'trial'
          ? 'trial'
          : entitlement.plan_code === 'solo_30'
            ? 'solo'
            : 'multi',
      trialExpiresAt: entitlement.kind === 'trial' ? entitlement.expires_at : null,
      lastOnlineVerifiedAt: new Date(cached.requestStartedWall).toISOString(),
      sessionValidUntil: new Date(
        cached.requestStartedWall + cached.graceUntil - cached.serverTime,
      ).toISOString(),
      lastSeenClockAt: new Date(cached.lastSeen).toISOString(),
      entitlement,
      ...(cached.serverProof ? { serverProof: cached.serverProof } : {}),
    };
    const key = await getSigningKey(true);
    await storage.setItem(
      OFFLINE_CACHE_KEY,
      JSON.stringify({ ...snapshot, signature: snapshotSignature(snapshot, key) }),
    );
  }

  async function observeClock(userId) {
    const generation = cacheGeneration;
    const result = resolveOfflineEntitlement(userId);
    if (!cached) return result;
    if (result.reason === 'offline_clock_invalid') {
      await clearCache();
      return result;
    }
    const now = wallNow();
    const expired = result.code === 'TRIAL_EXPIRED' || result.code === 'LICENSE_EXPIRED';
    if (now > cached.lastSeen || expired !== Boolean(cached.expired)) {
      cached.lastSeen = Math.max(now, cached.lastSeen);
      cached.expired = expired;
      try {
        await saveOfflineCache();
      } catch {
        console.error('Não foi possível salvar o relógio de segurança.');
        await clearCache();
        return deniedEntitlement('offline_storage_failed');
      }
    }
    if (generation !== cacheGeneration || !cached || cached.userId !== userId)
      return deniedEntitlement('validation_superseded');
    if (!cached.entitlement.allowed) return cached.entitlement;
    return result;
  }

  function getDeviceDetails() {
    deviceHash ??= resolveDeviceHash();
    deviceLabel ??= resolveMachineName();
    return {
      device_hash: deviceHash,
      ...(deviceLabel ? { device_label: deviceLabel } : {}),
    };
  }

  async function validateEntitlement({
    reactivate = false,
    onlineOnly = false,
    replaceMachineId = null,
  } = {}) {
    const sequence = ++validationSequence;
    let session;
    try {
      session = await getSession();
    } catch (error) {
      if (sequence !== validationSequence) return deniedEntitlement('validation_superseded');
      if (onlineOnly) return deniedEntitlement('session_unavailable');
      if (isNetworkFailure(error) && !reactivate) {
        const restoreError = await restoreOfflineCache();
        if (sequence !== validationSequence) return deniedEntitlement('validation_superseded');
        return cached
          ? { ...(await observeClock(cached.userId)), offline: true }
          : deniedEntitlement(restoreError || 'offline_unavailable');
      }
      await clearCache();
      return deniedEntitlement('session_unavailable');
    }
    if (sequence !== validationSequence) return deniedEntitlement('validation_superseded');

    const userId = session?.user?.id;
    if (!session?.access_token || typeof userId !== 'string' || !userId) {
      await clearCache();
      return deniedEntitlement('not_authenticated');
    }
    if (storage && !shouldPersistSession()) {
      await removeOfflineCache();
      if (sequence !== validationSequence) return deniedEntitlement('validation_superseded');
    }
    if (refreshSession && !sessionRefreshed) {
      try {
        const refreshed = await refreshSession();
        if (!refreshed?.access_token || refreshed.user?.id !== userId) {
          await clearCache();
          return deniedEntitlement('session_unavailable');
        }
        session = refreshed;
        sessionRefreshed = true;
      } catch (error) {
        if (sequence !== validationSequence) return deniedEntitlement('validation_superseded');
        if (onlineOnly) return deniedEntitlement('session_unavailable');
        if (isNetworkFailure(error) && !reactivate) {
          const restoreError = await restoreOfflineCache(userId);
          if (sequence !== validationSequence) return deniedEntitlement('validation_superseded');
          return cached
            ? { ...(await observeClock(userId)), offline: true }
            : deniedEntitlement(restoreError || 'offline_unavailable');
        }
        await clearCache();
        return deniedEntitlement('session_unavailable');
      }
    }
    if (cached && cached.userId !== userId) {
      cached = null;
      if (storage) await removeOfflineCache();
      if (sequence !== validationSequence) return deniedEntitlement('validation_superseded');
    }

    let requestStartedAt;
    let requestStartedWall;
    try {
      requestStartedAt = monotonicNow();
      requestStartedWall = wallNow();
      getDeviceDetails();
    } catch {
      await clearCache();
      return deniedEntitlement('device_identity_unavailable');
    }

    let response;
    const nonce = randomBytes(16).toString('hex');
    try {
      response = await validateLicense({
        ...getDeviceDetails(),
        offline_grace_hours: 168,
        nonce,
        ...(reactivate ? { reactivate: true } : {}),
        ...(replaceMachineId
          ? { replace_machine_id: replaceMachineId, confirm_transfer: true }
          : {}),
      });
    } catch (error) {
      if (sequence !== validationSequence) return deniedEntitlement('validation_superseded');
      const status = error?.context?.status ?? error?.status;
      if (Number.isInteger(status) && status >= 100 && status <= 599) {
        console.error(`Falha na validação de licença: a função Supabase retornou HTTP ${status}.`);
      } else if (isNetworkFailure(error)) {
        console.error('Falha de rede ao consultar a função Supabase de licença.');
      } else {
        console.error('Falha ao consultar a função Supabase de licença; status indisponível.');
      }
      if (error?.code === 'APP_OUTDATED' || error?.status === 426) {
        await clearCache();
        return {
          ...deniedEntitlement('app_outdated'),
          code: 'APP_OUTDATED',
          min_version: error.minVersion ?? error.payload?.minVersion ?? null,
          message: error.message,
        };
      }
      if (onlineOnly) {
        if (error?.status === 401) return deniedEntitlement('session_unavailable');
        return deniedEntitlement('server_validation_failed');
      }
      if (isNetworkFailure(error) && !reactivate) {
        const restoreError = await restoreOfflineCache(userId);
        if (sequence !== validationSequence) return deniedEntitlement('validation_superseded');
        return cached
          ? { ...(await observeClock(userId)), offline: true }
          : deniedEntitlement(restoreError || 'offline_unavailable');
      }
      await clearCache();
      return deniedEntitlement('server_validation_failed');
    }

    if (sequence !== validationSequence) return deniedEntitlement('validation_superseded');
    if (!response?.signed_entitlement) {
      console.error(
        'A função license-validate retornou uma resposta sem assinatura. Verifique o deploy da função assinada no projeto Supabase configurado.',
      );
    }
    const signedPayload = verifyEntitlement(response?.signed_entitlement, {
      key: verificationKey,
      deviceId: deviceHash,
      userId,
      nonce,
    });
    const entitlement = normalizeEntitlement(signedPayload);
    if (!entitlement) {
      if (response?.signed_entitlement && !signedPayload) {
        console.error(
          'A resposta assinada de license-validate é inválida: verifique a chave privada no Supabase, a chave pública do aplicativo e os dados vinculados à requisição.',
        );
      } else if (signedPayload) {
        console.error('A resposta assinada de license-validate contém dados de licença inválidos.');
      }
      await clearCache();
      return deniedEntitlement('invalid_server_response');
    }
    requestStartedAt = monotonicNow();
    requestStartedWall = wallNow();

    cached = {
      userId,
      email: typeof session.user.email === 'string' ? session.user.email : null,
      entitlement,
      serverProof: response.signed_entitlement,
      requestStartedAt,
      requestStartedWall,
      lastSeen: requestStartedWall,
      serverTime: Date.parse(entitlement.server_time),
      graceUntil:
        entitlement.offline_grace_until === null
          ? null
          : Date.parse(entitlement.offline_grace_until),
      expiresAt: entitlement.expires_at === null ? null : Date.parse(entitlement.expires_at),
    };

    if (storage) {
      try {
        if (entitlement.allowed && shouldPersistSession()) {
          await saveOfflineCache();
        } else {
          await removeOfflineCache();
        }
      } catch {
        console.error('Não foi possível salvar o acesso offline.');
        await clearCache();
        return deniedEntitlement('offline_storage_failed');
      }
      if (sequence !== validationSequence) {
        await removeOfflineCache();
        return deniedEntitlement('validation_superseded');
      }
    }
    return observeClock(userId);
  }

  const queueValidation = createSerialQueue((options, generation) =>
    generation === cacheGeneration
      ? validateEntitlement(options)
      : deniedEntitlement('validation_superseded'),
  );
  function getEntitlement(options) {
    return queueValidation(options, cacheGeneration);
  }

  async function clearCache() {
    validationSequence += 1;
    cacheGeneration += 1;
    cached = null;
    sessionRefreshed = false;
    if (storage) {
      await removeOfflineCache();
      await storage.removeItem('faderdeck-offline-entitlement-v1');
    }
  }

  async function getCachedEntitlement() {
    if (!cached) return deniedEntitlement('offline_unavailable');
    return observeClock(cached.userId);
  }

  return {
    clearCache,
    getCachedEntitlement,
    getOfflineSession: () => {
      if (!cached) return null;
      return { user: { id: cached.userId, email: cached.email } };
    },
    getEntitlement,
    startTrial: () => startTrial(getDeviceDetails()),
    reactivateDevice: () => getEntitlement({ reactivate: true }),
    transferDevice: (replaceMachineId) =>
      getEntitlement({ reactivate: true, onlineOnly: true, replaceMachineId }),
  };
}

module.exports = {
  createEntitlementService,
  generateDeviceHash,
  getDeviceHash,
  isNetworkFailure,
};
