export async function signEntitlement(payload, encodedPrivateKey) {
  if (typeof encodedPrivateKey !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encodedPrivateKey))
    throw new Error('FADERDECK_ENTITLEMENT_PRIVATE_KEY is missing or invalid.');
  const der = Uint8Array.from(atob(encodedPrivateKey), (character) => character.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, 'Ed25519', false, ['sign']);
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const signature = new Uint8Array(await crypto.subtle.sign('Ed25519', key, bytes));
  const encode = (data) =>
    btoa(Array.from(data, (byte) => String.fromCharCode(byte)).join(''))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return { payload: encode(bytes), signature: encode(signature) };
}
