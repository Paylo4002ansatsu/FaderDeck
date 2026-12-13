'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createMidiManager } = require('./bridge/midi-manager.cjs');
const { createLayoutPersistence } = require('./bridge/layout-persistence.cjs');
const { createHttpHandler } = require('./bridge/http-router.cjs');
const { createWebSocketGateway } = require('./bridge/websocket-gateway.cjs');
const { createTokenStore } = require('./bridge/token-store.cjs');
const { createPairedDevices } = require('./bridge/paired-devices.cjs');
const { networkAddresses, networkAddress } = require('./bridge/network-addresses.cjs');
const { createEntitlementService } = require('./bridge/entitlement-service.cjs');
const { createSecureStorage } = require('./bridge/secure-storage.cjs');
const { createSessionVault } = require('./bridge/session-vault.cjs');
const supabaseClient = require('./bridge/supabase-client.cjs');
const { createUpdateChecker } = require('./bridge/update-checker.cjs');
const { updatesFromMidi } = require('./bridge/control-state.cjs');
const { createAttemptLimiter, createLoginAttemptLimiter } = require('./bridge/rate-limiter.cjs');
const {
  createAtomicFileWriter,
  createSerialQueue,
  createAccountHistory,
} = require('./server-utils.cjs');

const configuredPort = Number(process.env.FADER_BRIDGE_PORT);
const BASE_PORT =
  Number.isInteger(configuredPort) && configuredPort >= 1 && configuredPort <= 65535
    ? configuredPort
    : 8787;
const configuredLanPort = Number(process.env.FADER_BRIDGE_LAN_PORT);
const BASE_LAN_PORT =
  Number.isInteger(configuredLanPort) && configuredLanPort >= 0 && configuredLanPort <= 65535
    ? configuredLanPort
    : 8788;
let PORT = BASE_PORT;
let LAN_PORT = BASE_LAN_PORT;
const HOST = '127.0.0.1';
const LAN_HOST = '0.0.0.0';
const DATA_DIR = process.env.FADERDECK_DATA_DIR || __dirname;
const accountHistory = createAccountHistory(path.join(DATA_DIR, '.faderdeck-account-history'));
const CLIENT_DIR = path.join(__dirname, 'client');
if (!fs.existsSync(path.join(CLIENT_DIR, 'index.html')))
  console.warn('Painel não encontrado: use o fader-bridge.zip gerado pelo build');
let TOKEN_FILE = '';
let TOKEN = '';
let tokenStore = null;
let pairedDevices = null;
let layoutPersistence = null;
let midi;
let midiManager = null;
let connectionManager = null;
let layout = { version: 0, pages: [], activePageId: '' };
let layoutInitialized = layout.pages.length > 0;
let layoutSeedOwner = null;
let initialized = false;
let shutdownPromise = null;
let entitlementRefreshTimer = null;
let operationalActivation = null;
let preferredMidiOutput = '';
let writeMidiPreference = null;
let secureStorage;
if (process.versions.electron) {
  const safeStorage = require('electron').safeStorage;
  try {
    secureStorage = createSessionVault(createSecureStorage(DATA_DIR, safeStorage));
    supabaseClient.configureAuthStorage(secureStorage);
  } catch (error) {
    if (
      safeStorage.isEncryptionAvailable() ||
      (!process.env.CI && process.env.FADERDECK_HEADLESS !== '1')
    )
      throw error;
    console.warn(
      'Armazenamento seguro indisponível; acesso offline após reiniciar desativado:',
      error.message,
    );
  }
}
const entitlementService = createEntitlementService({
  storage: secureStorage,
  shouldPersistSession: supabaseClient.shouldPersistSession,
  refreshSession: supabaseClient.refreshCurrentSession,
  getSavedSession: supabaseClient.getSavedSession,
});
let updateChecker = createUpdateChecker();
const loginLimiter = createLoginAttemptLimiter();
const pairingLimiter = createAttemptLimiter();

function initialize() {
  if (initialized) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  TOKEN_FILE = path.join(DATA_DIR, '.faderdeck-token');
  tokenStore = createTokenStore(TOKEN_FILE);
  TOKEN = tokenStore.loadOrCreate();
  pairedDevices = createPairedDevices(path.join(DATA_DIR, '.faderdeck-paired-devices.json'));
  layoutPersistence = createLayoutPersistence({
    filePath: path.join(DATA_DIR, 'faderdeck-layout.json'),
    onError: (prefix, error) => console.error(prefix, error.message),
  });
  layoutPersistence.initializeWriter();
  layout = layoutPersistence.load(layout);
  layoutInitialized = layout.pages.length > 0;
  if (process.platform === 'win32' || process.platform === 'darwin') {
    const preferencePath = path.join(DATA_DIR, 'midi-output.json');
    writeMidiPreference = createAtomicFileWriter(preferencePath);
    try {
      const saved = JSON.parse(fs.readFileSync(preferencePath, 'utf8'));
      if (typeof saved.outputName !== 'string') throw new Error('Preferência MIDI inválida.');
      preferredMidiOutput = saved.outputName;
    } catch (error) {
      if (error.code !== 'ENOENT')
        console.warn('Não foi possível carregar a saída MIDI salva:', error.message);
    }
  }

  initialized = true;
}

function initializeMidiManager() {
  if (midiManager) return;
  midi = require('@julusian/midi');
  midiManager = createMidiManager({ midi, platform: process.platform, broadcast: onMidiInput });
}

async function saveMidiOutputPreference(name) {
  if (!writeMidiPreference || !name || name === preferredMidiOutput) return;
  await writeMidiPreference(JSON.stringify({ outputName: name }));
  preferredMidiOutput = name;
}

const windowsMidiOperation = createSerialQueue(async (outputName) => {
  if (process.platform !== 'win32') throw new Error('Configuração disponível apenas no Windows.');
  initializeMidiManager();
  if (outputName !== undefined) {
    if (typeof outputName !== 'string' || !outputName)
      throw new Error('Selecione uma saída MIDI válida.');
    const ports = midiManager.listPorts();
    if (ports.warning) throw new Error(ports.warning);
    const port = ports.outputs.find((item) => item.name === outputName);
    if (!port) throw new Error('A saída MIDI selecionada não está mais disponível.');
    const inputIndex = ports.inputs.some((item) => item.index === midiManager.selectedInputIndex)
      ? midiManager.selectedInputIndex
      : -1;
    midiManager.selectPorts(port.index, inputIndex);
  }
  const result = midiManager.autoSelectWindowsOutput(preferredMidiOutput);
  await saveMidiOutputPreference(midiManager.selectedOutputName);
  return { ...result, outputName: midiManager.selectedOutputName };
});

async function activateOperationalBridge({ onlineOnly = false } = {}) {
  if (operationalActivation) return operationalActivation;
  if (connectionManager) return true;
  operationalActivation = startOperationalBridge({ onlineOnly });
  try {
    return await operationalActivation;
  } finally {
    operationalActivation = null;
  }
}

async function startOperationalBridge({ onlineOnly }) {
  const entitlement = await entitlementService.getEntitlement({ onlineOnly });
  if (entitlement?.allowed !== true) return false;

  try {
    initializeMidiManager();
    if (process.platform === 'darwin') {
      try {
        if (midiManager.initializeVirtualOutput())
          console.log('Porta MIDI virtual FaderDeck criada automaticamente.');
        midiManager.restorePreferredOutput(preferredMidiOutput);
      } catch (error) {
        console.warn('Não foi possível configurar a saída MIDI automaticamente:', error.message);
      }
    }
  } catch (error) {
    console.error('Não foi possível carregar @julusian/midi:', error.message);
    return false;
  }

  connectionManager = createWebSocketGateway({
    servers: [server, lanServer],
    getToken: () => TOKEN,
    getPairedDevices: () => pairedDevices,
    getLocalPort: () => PORT,
    layout: {
      get: () => layout,
      set: (nextLayout) => {
        layout = nextLayout;
      },
      isInitialized: () => layoutInitialized,
      setInitialized: (value) => {
        layoutInitialized = value;
      },
      getSeedOwner: () => layoutSeedOwner,
      setSeedOwner: (socket) => {
        layoutSeedOwner = socket;
      },
      payload: layoutPayload,
    },
    scheduleLayoutSave,
    midiManager: {
      send: (bytes) => midiManager.send(bytes),
      hasOutput: () => midiManager.hasOutput(),
    },
    entitlementService,
    pairingLimiter,
  });

  try {
    const firstLanPort = BASE_LAN_PORT === BASE_PORT && PORT < 65535 ? PORT + 1 : BASE_LAN_PORT;
    LAN_PORT = await listenWithFallback(lanServer, firstLanPort, LAN_HOST);
  } catch (error) {
    connectionManager.terminateAll();
    connectionManager = null;
    if (process.platform !== 'win32') {
      midiManager.shutdown();
      midiManager = null;
    }
    throw error;
  }
  console.log(`Acesso validado; ponte MIDI/WebSocket ativa (LAN ${LAN_PORT}).`);
  return true;
}

function broadcast(payload) {
  connectionManager?.broadcast(payload);
}

function onMidiInput(payload) {
  const result = updatesFromMidi(layout, payload.data);
  if (result.updates.length) {
    layout = result.layout;
    scheduleLayoutSave();
    broadcast({ type: 'controls', controls: result.updates, sourceId: '' });
  }
  broadcast(payload);
}

function layoutPayload() {
  return { type: 'layout', layout };
}

function persistLayout() {
  if (!layoutPersistence)
    return Promise.reject(new Error('O armazenamento do layout ainda não foi inicializado.'));
  return layoutPersistence.persist(layout);
}

function scheduleLayoutSave() {
  layoutPersistence.schedule(() => layout);
}

function rotateToken() {
  pairedDevices.clear();
  const nextToken = tokenStore.rotate();
  TOKEN = nextToken;
  connectionManager?.closeAll(4001, 'Código renovado');
  return nextToken;
}

function mobileUrl() {
  return `http://${networkAddress()}:${LAN_PORT}/#bridgeToken=${encodeURIComponent(TOKEN)}`;
}

function logServerError(error) {
  if (error.code !== 'EADDRINUSE') console.error(`Erro no servidor: ${error.message}`);
}

const httpHandler = createHttpHandler({
  clientDir: CLIENT_DIR,
  getPort: () => PORT,
  getLanPort: () => LAN_PORT,
  getToken: () => TOKEN,
  getPairedDevices: () => pairedDevices,
  onPairedDeviceRevoked: (id) => connectionManager?.closeDevice(id),
  getLayout: () => layout,
  setLayout: (nextLayout) => {
    layout = nextLayout;
  },
  setLayoutInitialized: (value) => {
    layoutInitialized = value;
  },
  getMidiManager: () => midiManager,
  onPortsSelected: async () => {
    await saveMidiOutputPreference(midiManager.selectedOutputName);
  },
  getConnectionStatus: () => connectionManager?.getStatus() ?? { remoteClients: 0 },
  networkAddresses,
  rotateToken,
  persistLayout,
  broadcast,
  entitlementService,
  accountHistory,
  activateOperationalBridge,
  supabaseClient,
  loginLimiter,
  pairingLimiter,
  updateChecker: { checkForUpdate: (options) => updateChecker.checkForUpdate(options) },
});
const server = http.createServer(httpHandler);
server.on('error', logServerError);
const lanServer = http.createServer(httpHandler);
lanServer.on('error', logServerError);

function listenWithFallback(listener, firstPort, host) {
  const lastPort = firstPort === 0 ? 0 : Math.min(firstPort + 20, 65535);
  let lastError;
  return (async () => {
    for (let candidate = firstPort; candidate <= lastPort; candidate += 1) {
      try {
        return await new Promise((resolve, reject) => {
          const onError = (error) => {
            listener.off('listening', onListening);
            reject(error);
          };
          const onListening = () => {
            listener.off('error', onError);
            resolve(listener.address().port);
          };
          listener.once('error', onError);
          listener.once('listening', onListening);
          listener.listen(candidate, host);
        });
      } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error;
        lastError = error;
      }
    }
    throw new Error(`Nenhuma porta livre encontrada a partir de ${firstPort}.`, {
      cause: lastError,
    });
  })();
}

function closeServer(listener) {
  if (!listener?.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      listener.closeAllConnections?.();
    }, 1500);
    try {
      listener.close(finish);
    } catch (error) {
      finish(error);
    }
  });
}

async function start(startPort = BASE_PORT, { currentVersion } = {}) {
  if (server.listening) return PORT;
  if (currentVersion !== undefined) updateChecker = createUpdateChecker({ currentVersion });
  initialize();
  if (process.platform === 'win32') {
    try {
      await windowsMidiOperation();
    } catch (error) {
      console.warn('Não foi possível configurar a saída MIDI automaticamente:', error.message);
    }
  }
  const firstPort =
    Number.isInteger(startPort) && startPort >= 0 && startPort <= 65535 ? startPort : BASE_PORT;
  PORT = await listenWithFallback(server, firstPort, HOST);
  const refreshEntitlement = async () => {
    try {
      const entitlement = await entitlementService.getEntitlement();
      if (entitlement?.allowed === true) {
        if (!connectionManager) await activateOperationalBridge();
      } else if (connectionManager) {
        connectionManager.terminateAll();
        connectionManager = null;
        if (process.platform !== 'win32') {
          midiManager?.shutdown();
          midiManager = null;
        }
        await closeServer(lanServer);
      }
    } catch {
      console.error('Não foi possível revalidar a licença; a ponte será bloqueada.');
      if (connectionManager) {
        connectionManager.terminateAll();
        connectionManager = null;
        if (process.platform !== 'win32') {
          midiManager?.shutdown();
          midiManager = null;
        }
        await closeServer(lanServer);
      }
    }
  };
  await refreshEntitlement();
  entitlementRefreshTimer = setInterval(refreshEntitlement, 30 * 1000);
  entitlementRefreshTimer.unref();
  console.log(
    `FaderDeck · painel local de autenticação na porta ${PORT}; ponte aguardando acesso válido.`,
  );
  if (require.main === module) {
    const ip = networkAddress();
    console.log(`Painel HTTP na rede: http://${ip}:${LAN_PORT}/`);
    console.log(`Admin / QR:        http://127.0.0.1:${PORT}/bridge`);
    console.log('Use somente uma rede local confiável; a conexão HTTP não é criptografada.');
    console.log('Pressione Ctrl+C para encerrar.\n');
  }
  return PORT;
}

async function shutdown() {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    clearInterval(entitlementRefreshTimer);
    entitlementRefreshTimer = null;
    if (initialized && layoutPersistence) {
      try {
        await layoutPersistence.flush(() => layout);
      } catch (error) {
        console.error('Falha ao salvar layout ao encerrar:', error.message);
      }
    }
    midiManager?.shutdown();
    connectionManager?.terminateAll();
    await Promise.all([closeServer(server), closeServer(lanServer)]);
  })();
  try {
    await shutdownPromise;
  } finally {
    shutdownPromise = null;
  }
}

if (require.main === module) {
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    shutdown()
      .then(() => {
        process.exitCode = 0;
      })
      .catch((error) => {
        console.error(`Falha ao encerrar a ponte: ${error.message}`);
        process.exitCode = 1;
      });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  start().catch((error) => {
    console.error(`Não foi possível iniciar a ponte: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  server,
  lanServer,
  start,
  stop: shutdown,
  shutdown,
  rotateToken,
  getToken: () => TOKEN,
  getPort: () => PORT,
  getLanPort: () => LAN_PORT,
  dataDir: DATA_DIR,
  networkAddress,
  networkAddresses,
  mobileUrl,
  hasMidi: () => Boolean(midiManager?.hasOutput()),
  isOperational: () => Boolean(connectionManager && lanServer.listening),
  setAppVersion: (version) => supabaseClient.setAppVersion(version),
  getUpdateStatus: () => updateChecker.checkForUpdate(),
  getWindowsMidiPorts: () => windowsMidiOperation(),
  selectWindowsMidiOutput: (name) => windowsMidiOperation(name),
};
