'use strict';

const WebSocket = require('ws');
const { parseRequestTarget } = require('../server-utils.cjs');
const {
  safeEqual,
  isLoopbackHost,
  isLoopbackRequest,
  isSameOriginLocalAdminRequest,
  hasSameOriginHost,
} = require('./auth.cjs');
const { attachWebSocketHandlers } = require('./websocket-handler.cjs');
const { createAttemptLimiter, requestAddress, rateLimitMessage } = require('./rate-limiter.cjs');

function rejectRateLimited(socket, retryAfter) {
  const body = JSON.stringify({ code: 'RATE_LIMITED', error: rateLimitMessage(retryAfter) });
  socket.end(
    `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${retryAfter}\r\nContent-Type: application/json; charset=utf-8\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

function createWebSocketGateway({
  servers,
  getToken,
  getPairedDevices = () => null,
  getLocalPort,
  layout,
  scheduleLayoutSave,
  midiManager,
  entitlementService,
  pairingLimiter = createAttemptLimiter(),
}) {
  const wss = new WebSocket.Server({ noServer: true, maxPayload: 1024 * 1024 });

  for (const server of servers) {
    server.on('upgrade', (request, socket, head) => {
      let requestUrl;
      try {
        ({ url: requestUrl } = parseRequestTarget(
          request.url || '/',
          request.headers.host || 'localhost',
        ));
      } catch {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        return;
      }
      const deviceId = requestUrl.searchParams.get('deviceId') || '';
      const deviceStore = getPairedDevices();
      const requestOrigin = request.headers.origin;
      let validOrigin = false;
      if (typeof requestOrigin === 'string') {
        try {
          validOrigin = new URL(requestOrigin).origin === requestOrigin;
        } catch {
          validOrigin = false;
        }
      }
      if (
        !validOrigin ||
        !hasSameOriginHost(request, (origin) => deviceStore?.allowsOrigin(deviceId, origin))
      ) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      const trustedLocalPanel =
        !request.socket.encrypted &&
        isLoopbackHost(requestUrl.hostname) &&
        isLoopbackRequest(request) &&
        isSameOriginLocalAdminRequest(request, getLocalPort());
      if (requestUrl.pathname !== '/ws') {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const address = requestAddress(request);
      const limit = pairingLimiter.check(address);
      if (!limit.allowed) {
        rejectRateLimited(socket, limit.retryAfter);
        return;
      }
      const origin = request.headers.origin || `http://${request.headers.host}`;
      const allowed = deviceId
        ? deviceStore?.verify(
            deviceId,
            origin,
            requestUrl.searchParams.get('nonce') || '',
            requestUrl.searchParams.get('proof') || '',
            'ws',
          )
        : safeEqual(requestUrl.searchParams.get('token') || '', getToken());
      if (!allowed) {
        const failure = pairingLimiter.fail(address);
        if (!failure.allowed) {
          rejectRateLimited(socket, failure.retryAfter);
          return;
        }
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      pairingLimiter.succeed(address);
      try {
        wss.handleUpgrade(request, socket, head, (client) => {
          client.authorized = true;
          client.deviceId = deviceId;
          client.isMobile =
            !trustedLocalPanel &&
            (requestUrl.searchParams.get('device') === 'mobile' ||
              /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(request.headers['user-agent'] || ''));
          wss.emit('connection', client, request);
        });
      } catch {
        socket.destroy();
      }
    });
  }

  function broadcast(payload, excludedClient = null) {
    const frame = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client !== excludedClient && client.readyState === WebSocket.OPEN && client.authorized)
        client.send(frame);
    }
  }

  attachWebSocketHandlers(wss, {
    getLayout: layout.get,
    setLayout: layout.set,
    isLayoutInitialized: layout.isInitialized,
    setLayoutInitialized: layout.setInitialized,
    getLayoutSeedOwner: layout.getSeedOwner,
    setLayoutSeedOwner: layout.setSeedOwner,
    layoutPayload: layout.payload,
    scheduleLayoutSave,
    broadcast,
    midiManager,
    entitlementService,
  });

  function getStatus() {
    const remote = [...wss.clients].filter(
      (client) =>
        client.readyState === WebSocket.OPEN &&
        !isLoopbackHost(client._socket?.remoteAddress || ''),
    );
    return {
      clients: wss.clients.size,
      remoteClients: remote.length,
      connectedMobileClients: [...wss.clients].filter(
        (client) => client.readyState === WebSocket.OPEN && client.authorized && client.isMobile,
      ).length,
      remoteAddresses: [
        ...new Set(remote.map((client) => client._socket?.remoteAddress).filter(Boolean)),
      ],
    };
  }

  wss.on('connection', (client) => {
    broadcast({
      type: 'mobile_status',
      connectedMobileClients: getStatus().connectedMobileClients,
    });
    if (client.isMobile) {
      broadcast(
        { type: 'mobile_connected', connectedMobileClients: getStatus().connectedMobileClients },
        client,
      );
      client.on('close', () => {
        broadcast({
          type: 'mobile_status',
          connectedMobileClients: getStatus().connectedMobileClients,
        });
      });
    }
  });

  function closeAll(code, reason) {
    for (const client of wss.clients) {
      client.authorized = false;
      try {
        client.close(code, reason);
      } catch {}
    }
  }

  function terminateAll() {
    for (const client of wss.clients) {
      client.authorized = false;
      try {
        client.terminate();
      } catch {}
    }
  }

  function closeDevice(deviceId) {
    for (const client of wss.clients) {
      if (client.deviceId !== deviceId) continue;
      client.authorized = false;
      client.close(4001, 'Pareamento revogado');
    }
  }

  return { broadcast, getStatus, closeAll, closeDevice, terminateAll, webSocketServer: wss };
}

module.exports = { createWebSocketGateway };
