/* global window, document, navigator, localStorage, crypto, URL, URLSearchParams, console, AbortController */
(() => {
  'use strict';

  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const query = new URLSearchParams(window.location.search);
  const qrToken = fragment.get('bridgeToken') || query.get('bridgeToken');
  const mobile =
    !/Electron\//i.test(navigator.userAgent) &&
    (/Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  if (!mobile) {
    const fragmentToken = fragment.get('bridgeToken');
    if (fragmentToken) {
      query.set('bridgeToken', fragmentToken);
      fragment.delete('bridgeToken');
      const hash = fragment.toString();
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}?${query.toString()}${hash ? `#${hash}` : ''}`,
      );
    }
    return;
  }

  const nativeFetch = window.fetch.bind(window);
  const NativeWebSocket = window.WebSocket;
  let handshake = null;
  let activeSocket = null;
  let candidateOffset = 0;
  let manualEndpoint = '';

  function report(error) {
    console.error('Não foi possível salvar o pareamento neste navegador.', error);
    const show = () => {
      const message = document.createElement('p');
      message.setAttribute('role', 'alert');
      message.textContent =
        'Não foi possível salvar o pareamento. Verifique o armazenamento do navegador e tente novamente.';
      document.body.prepend(message);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show);
    else show();
  }

  function randomHex(length) {
    return Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
  }

  function createId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  try {
    if (qrToken) {
      localStorage.setItem(
        'faderdeck_device_id',
        localStorage.getItem('faderdeck_device_id') || createId(),
      );
      localStorage.setItem('faderdeck_pair_pending', qrToken);
      localStorage.removeItem('faderdeck_pair_secret');
      localStorage.removeItem('faderdeck_bridge_token');
      localStorage.setItem('faderdeck-bridge-url-v1', window.location.host);
      localStorage.setItem('faderdeck-bridge-token-v1', 'paired-device');
      localStorage.removeItem('faderdeck_known_endpoints');
      localStorage.removeItem('faderdeck_discovered_endpoints');
      fragment.delete('bridgeToken');
      query.delete('bridgeToken');
      const search = query.toString();
      const hash = fragment.toString();
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${search ? `?${search}` : ''}${hash ? `#${hash}` : ''}`,
      );
    }
  } catch (error) {
    report(error);
    return;
  }

  function validEndpoint(value) {
    try {
      const url = new URL(`http://${value}`);
      if (
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash ||
        !url.port
      )
        return false;
      const localOrigin = ['localhost', '127.0.0.1'].includes(window.location.hostname);
      if (url.hostname === 'localhost') return /Android/i.test(navigator.userAgent) || localOrigin;
      const parts = url.hostname.split('.').map(Number);
      if (
        parts.length !== 4 ||
        parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
      )
        return false;
      return (
        parts[0] === 10 ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
        (parts[0] === 192 && parts[1] === 168) ||
        (parts[0] === 127 && (/Android/i.test(navigator.userAgent) || localOrigin))
      );
    } catch (error) {
      console.warn('Endereço de conexão inválido.', error);
      return false;
    }
  }

  function readList(key) {
    try {
      const entries = JSON.parse(localStorage.getItem(key) || '[]');
      if (!Array.isArray(entries)) throw new Error('Lista de endereços inválida.');
      return entries.filter((entry) => typeof entry === 'string' && validEndpoint(entry));
    } catch (error) {
      console.error('Não foi possível ler os endereços de conexão.', error);
      return [];
    }
  }

  function saveList(key, entries) {
    try {
      localStorage.setItem(
        key,
        JSON.stringify([...new Set(entries.filter(validEndpoint))].slice(0, 20)),
      );
    } catch (error) {
      report(error);
    }
  }

  function readDiscovered() {
    try {
      const entries = JSON.parse(localStorage.getItem('faderdeck_discovered_endpoints') || '[]');
      if (!Array.isArray(entries)) throw new Error('Lista de interfaces inválida.');
      return entries
        .map((entry) => (typeof entry === 'string' ? { endpoint: entry, type: 'lan' } : entry))
        .filter(
          (entry) =>
            entry &&
            typeof entry.endpoint === 'string' &&
            ['usb', 'lan'].includes(entry.type) &&
            validEndpoint(entry.endpoint),
        );
    } catch (error) {
      console.error('Não foi possível ler as interfaces descobertas.', error);
      return [];
    }
  }

  function candidates() {
    const discovered = readDiscovered();
    const usbAddresses = new Set(
      discovered.filter((entry) => entry.type === 'usb').map((entry) => entry.endpoint),
    );
    const addresses = [
      ...readList('faderdeck_known_endpoints'),
      ...discovered.map((entry) => entry.endpoint),
      ...(/Android/i.test(navigator.userAgent)
        ? [`localhost:${window.location.port || '8788'}`]
        : []),
    ];
    const usb = addresses.filter(
      (item) => usbAddresses.has(item) || /^(172\.20\.10\.|192\.168\.42\.|localhost:)/.test(item),
    );
    const wifi = addresses.filter((item) => !usb.includes(item));
    const rotate = (items) => {
      if (!items.length) return [];
      const unique = [...new Set(items)];
      const offset = candidateOffset % unique.length;
      return [...unique.slice(offset), ...unique.slice(0, offset)].slice(0, 2);
    };
    const ordered = [
      ...new Set([manualEndpoint, window.location.host, ...rotate(usb), ...rotate(wifi)]),
    ]
      .filter(Boolean)
      .filter(validEndpoint);
    candidateOffset += 1;
    return ordered;
  }

  async function pair(signal) {
    const pending = localStorage.getItem('faderdeck_pair_pending');
    if (!pending) return null;
    const response = await nativeFetch('/api/device/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: localStorage.getItem('faderdeck_device_id'),
        token: pending,
      }),
      cache: 'no-store',
      signal,
    });
    if (!response.ok) return response;
    const data = await response.json();
    if (!/^[a-f0-9]{64}$/i.test(data.secret))
      throw new Error('Credencial de dispositivo inválida.');
    try {
      localStorage.setItem('faderdeck_pair_secret', data.secret);
      localStorage.setItem('faderdeck_bridge_token', data.secret);
      localStorage.setItem('faderdeck-bridge-token-v1', 'paired-device');
      localStorage.removeItem('faderdeck_pair_pending');
    } catch (error) {
      report(error);
      throw error;
    }
    return null;
  }

  function equalProof(left, right) {
    if (typeof right !== 'string' || !/^[a-f0-9]{64}$/.test(right)) return false;
    let different = 0;
    for (let index = 0; index < left.length; index += 1)
      different |= left.charCodeAt(index) ^ right.charCodeAt(index);
    return different === 0;
  }

  window.fetch = async (input, options = {}) => {
    let url;
    try {
      url = new URL(
        typeof input === 'string' || input instanceof URL ? input : input.url,
        window.location.href,
      );
    } catch (error) {
      console.warn('Não foi possível analisar a URL de conexão.', error);
      return nativeFetch(input, options);
    }
    if (url.pathname !== '/api/auth' || !url.searchParams.has('token'))
      return nativeFetch(input, options);
    const id = localStorage.getItem('faderdeck_device_id');
    if (!id) return nativeFetch(input, options);
    const pairingFailure = await pair(options.signal);
    if (pairingFailure) return pairingFailure;
    const secret = localStorage.getItem('faderdeck_pair_secret');
    if (!secret) return nativeFetch(input, options);
    if (!window.FaderDeckPairCrypto) throw new Error('Autenticação do dispositivo indisponível.');
    let lastError = new Error('Nenhum endereço do FaderDeck respondeu.');
    for (const endpoint of candidates()) {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 900);
      const abort = () => controller.abort();
      options.signal?.addEventListener('abort', abort, { once: true });
      try {
        const clientNonce = randomHex(16);
        const target = new URL(`http://${endpoint}/api/device/challenge`);
        target.searchParams.set('deviceId', id);
        target.searchParams.set('clientNonce', clientNonce);
        const response = await nativeFetch(target, {
          cache: 'no-store',
          mode: 'cors',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Desafio recusado (${response.status}).`);
        const challenge = await response.json();
        if (!/^[a-f0-9]{32}$/.test(challenge.nonce)) throw new Error('Desafio inválido.');
        const proof = window.FaderDeckPairCrypto.sign(
          secret,
          `bridge:${id}:${clientNonce}:${challenge.nonce}`,
        );
        if (!equalProof(proof, challenge.proof))
          throw new Error('Identidade do computador não confirmada.');
        const auth = new URL(`http://${endpoint}/api/auth`);
        auth.searchParams.set('deviceId', id);
        auth.searchParams.set('nonce', challenge.nonce);
        auth.searchParams.set(
          'proof',
          window.FaderDeckPairCrypto.sign(secret, `auth:${id}:${challenge.nonce}`),
        );
        const authorized = await nativeFetch(auth, {
          ...options,
          signal: controller.signal,
          mode: 'cors',
        });
        if (authorized.status === 429) return authorized;
        if (!authorized.ok) throw new Error(`Autorização recusada (${authorized.status}).`);
        const data = await authorized.clone().json();
        if (!/^[a-f0-9]{32}$/.test(data.wsNonce)) throw new Error('Desafio WebSocket inválido.');
        const discovered = (Array.isArray(data.endpoints) ? data.endpoints : [])
          .map((item) => ({ endpoint: `${item.address}:${item.port}`, type: item.type }))
          .filter((item) => ['usb', 'lan'].includes(item.type) && validEndpoint(item.endpoint))
          .slice(0, 20);
        try {
          localStorage.setItem('faderdeck_discovered_endpoints', JSON.stringify(discovered));
        } catch (error) {
          report(error);
        }
        handshake = {
          endpoint,
          id,
          nonce: data.wsNonce,
          proof: window.FaderDeckPairCrypto.sign(secret, `ws:${id}:${data.wsNonce}`),
        };
        manualEndpoint = '';
        return authorized;
      } catch (error) {
        lastError = error;
      } finally {
        window.clearTimeout(timeout);
        options.signal?.removeEventListener('abort', abort);
      }
      if (options.signal?.aborted) break;
    }
    throw lastError;
  };

  function FaderDeckWebSocket(address, protocols) {
    const url = new URL(address, window.location.href);
    if (url.pathname === '/ws' && url.searchParams.get('device') === 'mobile' && handshake) {
      url.host = handshake.endpoint;
      url.searchParams.delete('token');
      url.searchParams.set('deviceId', handshake.id);
      url.searchParams.set('nonce', handshake.nonce);
      url.searchParams.set('proof', handshake.proof);
      handshake = null;
    }
    const socket =
      protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
    if (url.pathname === '/ws' && url.searchParams.get('device') === 'mobile') {
      activeSocket = socket;
      socket.addEventListener('open', () =>
        saveList('faderdeck_known_endpoints', [url.host, ...readList('faderdeck_known_endpoints')]),
      );
    }
    return socket;
  }
  FaderDeckWebSocket.prototype = NativeWebSocket.prototype;
  Object.setPrototypeOf(FaderDeckWebSocket, NativeWebSocket);
  window.WebSocket = FaderDeckWebSocket;

  window.addEventListener('faderdeck:bridge-status', (event) => {
    if (event.detail !== 'expired') return;
    try {
      localStorage.removeItem('faderdeck_pair_secret');
      localStorage.removeItem('faderdeck_bridge_token');
    } catch (error) {
      report(error);
    }
  });
  window.addEventListener('online', () => {
    if (activeSocket?.readyState === NativeWebSocket.OPEN) activeSocket.close();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && activeSocket?.readyState === NativeWebSocket.OPEN)
      activeSocket.close();
  });
  document.addEventListener('DOMContentLoaded', () => {
    const toolbar = document.querySelector('.fd-mobile-toolbar');
    if (!toolbar) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Parear';
    button.setAttribute('aria-label', 'Parear com novo QR ou IP');
    button.title = 'Parear com novo QR ou IP';
    button.addEventListener('click', () => {
      const value = window.prompt(
        'Informe o IP:porta do computador já pareado. Para outro computador, abra o novo QR pela câmera.',
      );
      if (!value) return;
      if (!localStorage.getItem('faderdeck_pair_secret')) {
        window.alert('Primeiro, abra o QR Code do FaderDeck pela câmera do celular.');
        return;
      }
      const endpoint = value
        .trim()
        .replace(/^http:\/\//i, '')
        .replace(/\/$/, '');
      if (!validEndpoint(endpoint)) {
        window.alert('Informe um IP local e uma porta válidos.');
        return;
      }
      manualEndpoint = endpoint;
      if (activeSocket?.readyState === NativeWebSocket.OPEN) activeSocket.close();
    });
    toolbar.append(button);
  });
})();
