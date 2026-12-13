'use strict';
// Processo principal do Electron: sobe a ponte e oferece o QR de pareamento no painel.
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  dialog,
  shell,
  clipboard,
  ipcMain,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { isTrustedPanelUrl, safeExternalUrl } = require('./electron-utils.cjs');
const { advertiseLanService } = require('./bridge/bonjour-advertisement.cjs');
const { createUpdateDownloader } = require('./bridge/update-downloader.cjs');

const BASE_PORT = 8787;
const AUTO_QR_DELAY_MS = 5000; // se nenhum celular conectar nesse tempo, mostra o QR sozinho
let bridge = null;
let port = BASE_PORT;
let tray = null;
let panelWindow = null;
let panelLoaded = Promise.resolve();
let remoteClients = 0;
let quitting = false;
let lastMenuKey = '';
let autoQrDone = false;
let statusTimer = null;
let autoQrTimer = null;
let stopBonjour = null;
let updateDownloader = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (bridge) openPanel().catch(reportPanelError);
  });
  app
    .whenReady()
    .then(boot)
    .catch((error) => {
      dialog.showErrorBox('FaderDeck', `Não foi possível iniciar: ${error.message}`);
      app.exit(1);
    });
}

// Mantém o app vivo na barra de menus quando as janelas fecham.
app.on('window-all-closed', () => {});
app.on('activate', () => {
  if (bridge) openPanel().catch(reportPanelError);
});
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('will-navigate', (event, destination) => {
    if (!isTrustedPanelUrl(destination, port)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (panelWindow && !panelWindow.isDestroyed() && contents === panelWindow.webContents)
      openExternalUrl(url);
    return { action: 'deny' };
  });
});
app.on('before-quit', (event) => {
  if (quitting || !bridge) return;
  event.preventDefault();
  quitting = true;
  if (statusTimer) clearInterval(statusTimer);
  if (autoQrTimer) clearTimeout(autoQrTimer);
  stopBonjour?.();
  Promise.resolve(bridge.shutdown())
    .catch((error) => console.error('Não foi possível encerrar a ponte:', error))
    .finally(() => app.exit(0));
});

async function boot() {
  const dataDir = app.getPath('userData');
  fs.mkdirSync(dataDir, { recursive: true });
  const firstRun = !fs.existsSync(path.join(dataDir, '.faderdeck-token'));

  process.env.FADERDECK_DATA_DIR = dataDir;
  try {
    bridge = require('./server.cjs');
    bridge.setAppVersion?.(app.getVersion());
    port = await bridge.start(BASE_PORT, { currentVersion: app.getVersion() });
    updateDownloader = createUpdateDownloader({
      getUpdateStatus: () => bridge.getUpdateStatus(),
      tempDir: app.getPath('temp'),
      openPath: async (file) => {
        const error = await shell.openPath(file);
        if (!error && process.platform === 'win32') setTimeout(() => app.quit(), 500);
        return error;
      },
    });
    if (process.platform === 'darwin' && bridge.isOperational?.())
      stopBonjour = advertiseLanService(bridge.getLanPort());
  } catch (error) {
    dialog.showErrorBox('FaderDeck', `Não foi possível iniciar a ponte MIDI.\n\n${error.message}`);
    if (bridge) await bridge.shutdown().catch(() => {});
    app.exit(1);
    return;
  }

  buildAppMenu();
  createTray();
  statusTimer = setInterval(refreshStatus, 3000);
  await refreshStatus();

  const openedAtLogin = app.getLoginItemSettings().wasOpenedAtLogin;
  if (openedAtLogin) return;
  await openPanel();
  if (!firstRun)
    autoQrTimer = setTimeout(() => {
      autoShowQrIfNeeded().catch(reportPanelError);
    }, AUTO_QR_DELAY_MS);
}

// Mostra o QR sozinho, uma vez por abertura, se nenhum celular reconectou.
async function autoShowQrIfNeeded() {
  if (autoQrDone) return;
  autoQrDone = true;
  await refreshStatus();
  if (remoteClients === 0 && panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()) {
    const updateBusy = await panelWindow.webContents.executeJavaScript(
      'window.__fdUpdateCheckPending || !!document.querySelector(".fd-update-overlay")',
    );
    if (!updateBusy) await showQr();
  }
}

// ---------- janela do painel ----------
function openExternalUrl(value) {
  const target = safeExternalUrl(value);
  if (!target) {
    dialog.showErrorBox('FaderDeck', 'Este link externo não é permitido.');
    return;
  }
  const reportExternalError = (error) => {
    console.error('Não foi possível abrir o link externo:', error);
    dialog.showErrorBox('FaderDeck', 'Não foi possível abrir o link no navegador.');
  };
  try {
    shell.openExternal(target).catch(reportExternalError);
  } catch (error) {
    reportExternalError(error);
  }
}

function reportPanelError(error) {
  console.error('Não foi possível abrir o painel:', error);
  if (!quitting)
    dialog.showErrorBox(
      'FaderDeck',
      `Não foi possível abrir o painel.\n\n${error.message || error}`,
    );
}

function openPanel() {
  if (panelWindow && !panelWindow.isDestroyed()) {
    const existingWindow = panelWindow;
    return panelLoaded.then(() => {
      if (!existingWindow.isDestroyed()) {
        existingWindow.show();
        existingWindow.focus();
      }
    });
  }
  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 720,
    minHeight: 480,
    title: 'FaderDeck',
    backgroundColor: '#13201f',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
      preload: path.join(__dirname, 'update-preload.cjs'),
    },
  });
  panelWindow = window;
  const contents = window.webContents;
  window.on('closed', () => {
    if (panelWindow === window) {
      panelWindow = null;
      panelLoaded = Promise.resolve();
    }
  });
  panelLoaded = window
    .loadURL(`http://127.0.0.1:${port}/`)
    .then(async () => {
      if (window.isDestroyed() || !isTrustedPanelUrl(contents.getURL(), port))
        throw new Error('A janela deixou a origem local esperada.');
      if (!window.isDestroyed()) {
        try {
          const updateModal = fs.readFileSync(
            path.join(__dirname, 'client', 'update-modal.js'),
            'utf8',
          );
          await contents.executeJavaScript(updateModal);
        } catch (error) {
          console.error('Não foi possível verificar atualizações no painel:', error);
        }
      }
      if (!window.isDestroyed()) {
        try {
          const overlay = fs.readFileSync(path.join(__dirname, 'assets', 'qr-overlay.js'), 'utf8');
          const overlayStyles = fs.readFileSync(
            path.join(__dirname, 'assets', 'qr-overlay.css'),
            'utf8',
          );
          const overlayTemplates = fs.readFileSync(
            path.join(__dirname, 'assets', 'qr-overlay.html'),
            'utf8',
          );
          await contents.insertCSS(overlayStyles);
          await contents.executeJavaScript(
            `window.__fdDesktopVersion = ${JSON.stringify(app.getVersion())};\n` +
              `window.__fdQrTemplates = ${JSON.stringify(overlayTemplates)};\n${overlay}`,
          );
        } catch (error) {
          console.error('Não foi possível iniciar o painel de conta:', error);
          throw error;
        }
      }
      if (!window.isDestroyed()) {
        window.show();
        window.focus();
      }
    })
    .catch((error) => {
      if (!window.isDestroyed()) window.destroy();
      if (panelWindow === window) panelWindow = null;
      throw error;
    });
  return panelLoaded;
}

for (const action of ['start', 'status', 'open']) {
  ipcMain.handle(`faderdeck-update:${action}`, (event) => {
    if (
      !panelWindow ||
      event.sender !== panelWindow.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !isTrustedPanelUrl(event.senderFrame.url, port) ||
      !updateDownloader
    ) {
      throw new Error('Acesso à atualização não autorizado.');
    }
    return updateDownloader[action]();
  });
}

function isTrustedPanelEvent(event) {
  return (
    panelWindow &&
    event.sender === panelWindow.webContents &&
    event.senderFrame === event.sender.mainFrame &&
    isTrustedPanelUrl(event.senderFrame.url, port)
  );
}

for (const [action, handler] of [
  ['status', () => bridge.getWindowsMidiPorts()],
  ['select', (name) => bridge.selectWindowsMidiOutput(name)],
  [
    'open-loopmidi',
    () => shell.openExternal('https://www.tobias-erichsen.de/software/loopmidi.html'),
  ],
]) {
  ipcMain.handle(`faderdeck-midi:${action}`, (event, name) => {
    if (!isTrustedPanelEvent(event) || process.platform !== 'win32' || !bridge)
      throw new Error('Acesso à configuração MIDI não autorizado.');
    return handler(name);
  });
}

async function showQr() {
  await openPanel();
  if (!panelWindow || panelWindow.isDestroyed()) return;
  panelWindow.show();
  panelWindow.focus();
  try {
    await panelWindow.webContents.executeJavaScript('window.__fdShowQr && window.__fdShowQr()');
  } catch {}
}

// ---------- menu do app (barra superior do macOS) ----------
function buildAppMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'FaderDeck',
        submenu: [
          { role: 'about', label: 'Sobre o FaderDeck' },
          { type: 'separator' },
          {
            label: 'Conectar celular (QR)…',
            accelerator: 'CmdOrCtrl+K',
            click: () => showQr().catch(reportPanelError),
          },
          {
            label: 'Portas MIDI…',
            click: () => showQr().catch(reportPanelError),
          },
          { type: 'separator' },
          { role: 'hide', label: 'Ocultar FaderDeck' },
          { role: 'hideOthers', label: 'Ocultar outros' },
          { role: 'unhide', label: 'Mostrar todos' },
          { type: 'separator' },
          { label: 'Sair do FaderDeck', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
        ],
      },
      { role: 'editMenu', label: 'Editar' },
      {
        label: 'Visualizar',
        submenu: [
          { role: 'reload', label: 'Recarregar' },
          { role: 'togglefullscreen', label: 'Tela cheia' },
          { type: 'separator' },
          { role: 'resetZoom', label: 'Tamanho real' },
          { role: 'zoomIn', label: 'Aumentar' },
          { role: 'zoomOut', label: 'Diminuir' },
        ],
      },
      { role: 'windowMenu', label: 'Janela' },
    ]),
  );
}

// ---------- barra de menus (ícone) ----------
function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'trayTemplate.png'));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip('FaderDeck');
  buildTrayMenu();
}

function buildTrayMenu() {
  const statusLine =
    remoteClients > 0
      ? `Ponte ativa · ${remoteClients} aparelho(s) conectado(s)`
      : 'Ponte ativa · nenhum celular conectado';
  const midiLine =
    bridge && bridge.hasMidi()
      ? 'Porta MIDI: FaderDeck (pronta)'
      : 'Porta MIDI: escolha uma saída em “Portas MIDI”';
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: statusLine, enabled: false },
      { label: midiLine, enabled: false },
      { type: 'separator' },
      { label: 'Conectar celular (QR)…', click: () => showQr().catch(reportPanelError) },
      { label: 'Abrir painel', click: () => openPanel().catch(reportPanelError) },
      { label: 'Copiar link do celular', click: () => clipboard.writeText(bridge.mobileUrl()) },
      {
        label: 'Portas MIDI…',
        click: () => showQr().catch(reportPanelError),
      },
      { type: 'separator' },
      { label: 'Renovar código de pareamento…', click: renewToken },
      {
        label: 'Configurações',
        submenu: [
          {
            label: 'Importar dados da ponte antiga…',
            click: () =>
              offerImport(app.getPath('userData')).catch((error) => {
                console.error('Não foi possível importar os dados da ponte:', error);
                dialog.showErrorBox(
                  'FaderDeck',
                  `Não foi possível importar os dados da ponte. Reinicie o FaderDeck e tente novamente.\n\n${error.message}`,
                );
              }),
          },
        ],
      },
      {
        label: 'Abrir ao iniciar o computador',
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: (item) =>
          app.setLoginItemSettings({ openAtLogin: item.checked, openAsHidden: true }),
      },
      { label: 'Mostrar pasta de dados', click: () => shell.openPath(app.getPath('userData')) },
      { type: 'separator' },
      { label: 'Sair do FaderDeck', click: () => app.quit() },
    ]),
  );
  tray.setTitle(remoteClients > 0 ? ` ${remoteClients}` : '');
}

async function refreshStatus() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/status`, {
      cache: 'no-store',
      headers: { 'X-FaderDeck-Token': bridge.getToken() },
    });
    const data = await response.json();
    remoteClients = Number(data.remoteClients) || 0;
  } catch {
    remoteClients = 0;
  }
  const key = `${remoteClients}|${bridge && bridge.hasMidi()}`;
  if (tray && key !== lastMenuKey) {
    lastMenuKey = key;
    buildTrayMenu();
  }
}

async function renewToken() {
  const answer = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Gerar novo código', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    message: 'Gerar um novo código de pareamento?',
    detail: 'Todos os celulares conectados precisarão escanear o QR novamente.',
  });
  if (answer.response !== 0) return;
  try {
    bridge.rotateToken();
    await showQr();
  } catch (error) {
    reportPanelError(error);
  }
}

// ---------- importar dados da ponte antiga ----------
async function offerImport(dataDir) {
  const picked = await dialog.showOpenDialog({
    title: 'Escolha a pasta antiga do fader-bridge',
    properties: ['openDirectory'],
    message: 'Escolha a pasta que contém faderdeck-layout.json e .faderdeck-token.',
  });
  if (picked.canceled || !picked.filePaths[0]) return;
  const source = picked.filePaths[0];
  const names = ['faderdeck-layout.json', '.faderdeck-token'];
  const found = names.filter((name) => fs.existsSync(path.join(source, name)));
  if (found.length === 0) {
    await dialog.showMessageBox({
      type: 'warning',
      message: 'Não encontrei os arquivos nessa pasta.',
      detail: 'Procure por faderdeck-layout.json e .faderdeck-token (ocultos).',
    });
    return;
  }
  if (bridge) await bridge.shutdown(); // grava o estado atual antes de substituir
  for (const name of found) {
    const target = path.join(dataDir, name);
    if (fs.existsSync(target)) fs.copyFileSync(target, `${target}.bak`);
    fs.copyFileSync(path.join(source, name), target);
    if (name === '.faderdeck-token') {
      try {
        fs.chmodSync(target, 0o600);
      } catch {}
    }
  }
  await dialog.showMessageBox({
    message: 'Dados importados.',
    detail: 'O FaderDeck vai reiniciar.',
  });
  app.relaunch();
  app.exit(0);
}
