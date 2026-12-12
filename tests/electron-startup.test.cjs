'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const mainSource = fs.readFileSync(path.join(root, 'main.js'), 'utf8');

async function startMain(dataDir, platform) {
  const calls = {
    messages: [],
    openDialogs: [],
    errors: [],
    scripts: [],
    styles: [],
    timeouts: [],
    timeoutDelays: [],
    quits: 0,
    relaunches: 0,
    exits: [],
    starts: 0,
    shutdowns: 0,
    windows: 0,
    handlers: {},
    externalUrls: [],
  };
  const app = new EventEmitter();
  Object.assign(app, {
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: (name) => (name === 'userData' ? dataDir : os.tmpdir()),
    getVersion: () => '1.0.10',
    getLoginItemSettings: () => ({ wasOpenedAtLogin: false, openAtLogin: false }),
    setLoginItemSettings: () => {},
    quit: () => calls.quits++,
    exit: (code) => calls.exits.push(code),
    relaunch: () => calls.relaunches++,
  });
  const bridge = {
    start: async () => {
      calls.starts++;
      const tokenPath = path.join(dataDir, '.faderdeck-token');
      if (!fs.existsSync(tokenPath)) fs.writeFileSync(tokenPath, 'new-pairing-token');
      return 8787;
    },
    getLanPort: () => 8788,
    hasMidi: () => true,
    getWindowsMidiPorts: () => ({ outputName: 'loopMIDI' }),
    selectWindowsMidiOutput: (name) => name,
    getToken: () => 'token',
    shutdown: async () => {
      calls.shutdowns++;
    },
  };
  class BrowserWindow {
    constructor() {
      calls.windows++;
      this.webContents = {
        on: () => {},
        setWindowOpenHandler: () => {},
        getURL: () => 'http://127.0.0.1:8787/',
        insertCSS: async (css) => calls.styles.push(css),
        executeJavaScript: async (script) => {
          calls.scripts.push(script);
          if (script.includes('window.__fdUpdateCheckPending')) return calls.updateBusy;
        },
      };
      this.webContents.mainFrame = { url: 'http://127.0.0.1:8787/' };
      calls.panelContents = this.webContents;
    }
    on() {}
    isDestroyed() {
      return false;
    }
    isVisible() {
      return true;
    }
    show() {}
    focus() {}
    async loadURL() {}
  }
  class Tray {
    setToolTip() {}
    setTitle() {}
    setContextMenu(menu) {
      calls.trayMenu = menu;
    }
  }
  const electron = {
    app,
    BrowserWindow,
    Tray,
    Menu: {
      buildFromTemplate: (template) => template,
      setApplicationMenu: (menu) => (calls.appMenu = menu),
    },
    nativeImage: { createFromPath: () => ({ setTemplateImage: () => {} }) },
    dialog: {
      showMessageBox: async (options) => {
        calls.messages.push(options);
        return { response: 0 };
      },
      showOpenDialog: async (options) => {
        calls.openDialogs.push(options);
        return calls.selection || { canceled: true, filePaths: [] };
      },
      showErrorBox: (title, message) => calls.errors.push({ title, message }),
    },
    shell: {
      openPath: async () => calls.openPathError || '',
      openExternal: async (url) => calls.externalUrls.push(url),
    },
    clipboard: { writeText: () => {} },
    ipcMain: { handle: (name, handler) => (calls.handlers[name] = handler) },
  };
  const dependencies = {
    electron,
    './electron-utils.cjs': require('../electron-utils.cjs'),
    './bridge/bonjour-advertisement.cjs': { advertiseLanService: () => () => {} },
    './bridge/update-downloader.cjs': {
      createUpdateDownloader: (options) => {
        calls.updater = options;
        return {};
      },
    },
    './server.cjs': bridge,
  };
  vm.runInNewContext(mainSource, {
    require: (name) => dependencies[name] || require(name),
    __dirname: root,
    process: { platform, env: {} },
    console,
    fetch: async () => ({ json: async () => ({ remoteClients: 0 }) }),
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (callback, delay) => {
      calls.timeouts.push(callback);
      calls.timeoutDelays.push(delay);
      return 1;
    },
    clearTimeout: () => {},
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.errors, []);
  return calls;
}

test('fresh installations start without migration dialogs or automatic QR popups', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-first-run-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const [platform, existingDirectory] of [
    ['darwin', false],
    ['win32', true],
  ]) {
    const dataDir = path.join(directory, platform);
    if (existingDirectory) fs.mkdirSync(dataDir);
    const calls = await startMain(dataDir, platform);
    assert.equal(calls.starts, 1);
    assert.equal(calls.windows, 1);
    assert.ok(
      calls.scripts.some((script) => script.includes('window.__fdDesktopVersion = "1.0.10";')),
    );
    assert.ok(calls.styles.some((css) => css.includes('.fdqr-card')));
    assert.ok(calls.scripts.some((script) => script.includes('fdqr-pairing-template')));
    assert.equal(
      fs.readFileSync(path.join(dataDir, '.faderdeck-token'), 'utf8'),
      'new-pairing-token',
    );
    assert.deepEqual(calls.openDialogs, []);
    assert.deepEqual(calls.messages, []);
    assert.deepEqual(calls.timeouts, []);
    assert.equal(
      calls.scripts.some((script) => script.includes('window.__fdShowQr &&')),
      false,
    );
  }
});

test('MIDI menu opens the pairing modal directly instead of the administration page', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-midi-menu-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls = await startMain(directory, 'win32');
  const menuItem = calls.appMenu[0].submenu.find((item) => item.label === 'Portas MIDI…');
  assert.ok(menuItem);
  menuItem.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(calls.scripts.some((script) => script.includes('window.__fdShowQr &&')));
});

test('Windows MIDI IPC requires the trusted main frame and opens only the official site', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-midi-ipc-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls = await startMain(directory, 'win32');
  const sender = calls.panelContents;
  const event = { sender, senderFrame: sender.mainFrame };
  assert.equal(calls.handlers['faderdeck-midi:status'](event).outputName, 'loopMIDI');
  assert.equal(calls.handlers['faderdeck-midi:select'](event, 'Synth'), 'Synth');
  await calls.handlers['faderdeck-midi:open-loopmidi'](event);
  assert.deepEqual(calls.externalUrls, ['https://www.tobias-erichsen.de/software/loopmidi.html']);
  assert.throws(() =>
    calls.handlers['faderdeck-midi:status']({ sender, senderFrame: { url: sender.mainFrame.url } }),
  );
  sender.mainFrame.url = 'https://example.com/';
  assert.throws(() => calls.handlers['faderdeck-midi:status'](event));
  const mac = await startMain(directory, 'darwin');
  assert.throws(() =>
    mac.handlers['faderdeck-midi:status']({
      sender: mac.panelContents,
      senderFrame: mac.panelContents.mainFrame,
    }),
  );
});

test('automatic QR does not cover a pending or visible update', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-update-qr-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const updateBusy of [true, false]) {
    const dataDir = path.join(directory, String(updateBusy));
    fs.mkdirSync(dataDir);
    fs.writeFileSync(path.join(dataDir, '.faderdeck-token'), 'token');
    const calls = await startMain(dataDir, 'darwin');
    calls.updateBusy = updateBusy;
    calls.timeouts[0]();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      calls.scripts.some((script) => script.includes('window.__fdShowQr &&')),
      !updateBusy,
    );
  }
});

test('Windows quits after opening the installer, but not after an error or on macOS', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-update-open-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const windows = await startMain(path.join(directory, 'windows'), 'win32');
  windows.openPathError = 'Não foi possível abrir';
  assert.equal(await windows.updater.openPath('installer.exe'), windows.openPathError);
  assert.equal(windows.timeouts.length, 0);
  windows.openPathError = '';
  assert.equal(await windows.updater.openPath('installer.exe'), '');
  assert.deepEqual(windows.timeoutDelays, [500]);
  assert.equal(windows.quits, 0);
  windows.timeouts[0]();
  assert.equal(windows.quits, 1);

  const mac = await startMain(path.join(directory, 'mac'), 'darwin');
  assert.equal(await mac.updater.openPath('installer.dmg'), '');
  assert.equal(mac.timeouts.length, 0);
  assert.equal(mac.quits, 0);
});

test('legacy import remains available in settings and preserves existing files', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-import-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dataDir = path.join(directory, 'current');
  const legacyDir = path.join(directory, 'legacy');
  fs.mkdirSync(dataDir);
  fs.mkdirSync(legacyDir);
  fs.writeFileSync(path.join(dataDir, '.faderdeck-token'), 'current-token');
  fs.writeFileSync(path.join(dataDir, 'faderdeck-layout.json'), 'current-layout');
  fs.writeFileSync(path.join(legacyDir, '.faderdeck-token'), 'legacy-token');
  fs.writeFileSync(path.join(legacyDir, 'faderdeck-layout.json'), 'legacy-layout');
  const calls = await startMain(dataDir, 'win32');
  assert.equal(calls.timeouts.length, 1);
  assert.deepEqual(calls.openDialogs, []);
  assert.ok(calls.trayMenu.some((item) => item.label === 'Abrir ao iniciar o computador'));
  const settings = calls.trayMenu.find((item) => item.label === 'Configurações');
  const importer = settings.submenu.find(
    (item) => item.label === 'Importar dados da ponte antiga…',
  );
  await importer.click();
  assert.equal(calls.shutdowns, 0);
  assert.equal(calls.relaunches, 0);
  calls.selection = { canceled: false, filePaths: [legacyDir] };
  await importer.click();
  assert.equal(calls.openDialogs.length, 2);
  assert.doesNotMatch(calls.openDialogs[0].message, /Finder|Mac/);
  assert.equal(calls.shutdowns, 1);
  assert.equal(fs.readFileSync(path.join(dataDir, '.faderdeck-token'), 'utf8'), 'legacy-token');
  assert.equal(
    fs.readFileSync(path.join(dataDir, '.faderdeck-token.bak'), 'utf8'),
    'current-token',
  );
  assert.equal(
    fs.readFileSync(path.join(dataDir, 'faderdeck-layout.json'), 'utf8'),
    'legacy-layout',
  );
  assert.equal(
    fs.readFileSync(path.join(dataDir, 'faderdeck-layout.json.bak'), 'utf8'),
    'current-layout',
  );
  assert.equal(calls.messages[0].message, 'Dados importados.');
  assert.equal(calls.relaunches, 1);
  assert.deepEqual(calls.exits, [0]);
});
