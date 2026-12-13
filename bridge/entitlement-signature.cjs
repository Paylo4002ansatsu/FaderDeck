'use strict';

const { createPublicKey, verify } = require('node:crypto');

const publicKey = createPublicKey({
  key: Buffer.from('MCowBQYDK2VwAyEA2SGkjpJIntaGJx1IKJLF7IVHkEnKnlkGvPzD65eTZIc=', 'base64'),
  format: 'der',
  type: 'spki',
});

function verifyEntitlement(envelope, { key = publicKey, deviceId, userId, nonce } = {}) {
  if (
    !envelope ||
    typeof envelope.payload !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(envelope.payload) ||
    typeof envelope.signature !== 'string' ||
    !/^[A-Za-z0-9_-]{86}$/.test(envelope.signature)
  )
    return null;
  try {
    const bytes = Buffer.from(envelope.payload, 'base64url');
    const signature = Buffer.from(envelope.signature, 'base64url');
    if (!verify(null, bytes, key, signature)) return null;
    const payload = JSON.parse(bytes.toString('utf8'));
    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      payload.device_id !== deviceId ||
      payload.user_id !== userId ||
      !/^[a-f0-9]{32}$/.test(payload.nonce) ||
      (nonce && payload.nonce !== nonce) ||
      typeof payload.issued_at !== 'string' ||
      payload.issued_at !== payload.server_time ||
      (payload.kind === 'license' && payload.allowed && typeof payload.license_id !== 'string') ||
      (payload.kind !== 'license' && payload.license_id !== null)
    )
      return null;
    return payload;
  } catch (error) {
    console.error('Não foi possível verificar a assinatura da licença:', error.message);
    return null;
  }
}

module.exports = { verifyEntitlement };
