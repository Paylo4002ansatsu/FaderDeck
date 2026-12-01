'use strict';

const RELEASES_PAGE = 'https://github.com/Paylo4002ansatsu/FaderDeck/releases/latest';
let pendingUpdate = null;
let accountAllowed = false;
let accountCheckComplete = false;
let updateOverlay = null;
let updateMandatory = false;
let closeUpdateModal = null;
window.__fdUpdateCheckPending = true;

function isAccountAllowed(status) {
  return status?.session?.authenticated === true && status.entitlement?.allowed === true;
}

function showPendingUpdate() {
  if (
    !accountCheckComplete ||
    !accountAllowed ||
    !pendingUpdate ||
    updateOverlay ||
    window.__fdAccountOverlayBusy?.()
  ) {
    return;
  }
  addUpdateModal(pendingUpdate);
}

window.addEventListener('faderdeck:account-status', (event) => {
  if (event.detail?.app_outdated === true) {
    if (updateOverlay && updateMandatory) return;
    if (updateOverlay) closeUpdateModal?.(false, true);
    const latest = event.detail.min_supported_version || 'atual';
    addUpdateModal({
      currentVersion: event.detail.current_version || 'instalada',
      latestVersion: latest,
      updateAvailable: true,
      mandatory: true,
      releaseUrl: RELEASES_PAGE,
      releaseNotes: 'Esta versão não é mais suportada.',
    });
    return;
  }
  accountCheckComplete = true;
  accountAllowed = isAccountAllowed(event.detail);
  if (!accountAllowed) closeUpdateModal?.(false);
  else showPendingUpdate();
});

function trustedDownloadUrl(value) {
  if (typeof value !== 'string') return RELEASES_PAGE;
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      ['github.com', 'objects.githubusercontent.com'].includes(url.hostname)
    ) {
      return url.toString();
    }
  } catch {}
  return RELEASES_PAGE;
}

function readableNotes(value) {
  if (typeof value !== 'string') return [];
  const lines = value.split(/\r?\n/);
  const hasHeadings = lines.some((line) => /^\s*#{2,3}\s/.test(line));
  let visible = !hasHeadings;
  const notes = [];
  for (const line of lines) {
    if (/^\s*#{2,3}\s/.test(line)) {
      visible =
        /^\s*#{2,3}\s+(?:Destaques para você|Destaques|Novidades para (?:o usuário|você)|Novidades)\s*#*\s*$/i.test(
          line,
        );
      continue;
    }
    if (!visible) continue;
    const note = line
      .replace(/^\s*(?:[-+*]|\d+[.)])\s+/, '')
      .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/<[^>]*>/g, '')
      .replace(/[#*_`~]/g, '')
      .trim();
    if (
      !note ||
      /https?:\/\/|www\.|full changelog|\bcache\b|testes?\s+de\s+regress[aã]o|refatoraç[aã]o|migrations?|\brls\b|ci\s*\/\s*cd|\bbuild\b/i.test(
        note,
      )
    )
      continue;
    notes.push(note);
  }
  return notes;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function addUpdateModal(status) {
  const mandatory = status.mandatory === true;
  if (status.updateAvailable !== true && !mandatory) return;

  const overlay = document.createElement('div');
  overlay.className = 'fd-update-overlay';
  updateOverlay = overlay;
  updateMandatory = mandatory;

  const dialog = document.createElement('section');
  dialog.className = 'fd-update-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'fd-update-title');

  const heading = document.createElement('p');
  heading.className = 'fd-update-eyebrow';
  heading.textContent = 'NOVA VERSÃO DISPONÍVEL';

  const title = document.createElement('h2');
  title.id = 'fd-update-title';
  title.textContent = `FaderDeck ${status.latestVersion}`;

  const version = document.createElement('p');
  version.className = 'fd-update-version';
  version.textContent = `Versão atual: ${status.currentVersion}`;

  const actions = document.createElement('div');
  actions.className = 'fd-update-actions';

  const download = document.createElement('button');
  download.className = 'fd-update-primary';
  download.type = 'button';
  download.textContent = 'Atualizar agora';
  actions.append(download);

  const progressArea = document.createElement('div');
  progressArea.className = 'fd-update-progress';
  progressArea.hidden = true;
  progressArea.setAttribute('aria-live', 'polite');
  const message = document.createElement('p');
  const progress = document.createElement('progress');
  progress.max = 100;
  progress.value = 0;
  progress.setAttribute('aria-label', 'Progresso do download');
  const details = document.createElement('p');
  details.className = 'fd-update-progress-details';
  progressArea.append(message, progress, details);

  const fallback = document.createElement('a');
  fallback.className = 'fd-update-fallback';
  fallback.href = trustedDownloadUrl(status.releaseUrl);
  fallback.textContent = 'Abrir página de download no navegador';
  fallback.target = '_blank';
  fallback.rel = 'noopener noreferrer';
  fallback.hidden = true;

  const dismiss = document.createElement('button');
  dismiss.className = 'fd-update-secondary';
  dismiss.type = 'button';
  dismiss.textContent = 'Continuar na versão atual';
  dismiss.addEventListener('click', () => closeModal(true));
  if (!mandatory) actions.append(dismiss);

  dialog.append(heading, title, version);
  const notes = readableNotes(status.releaseNotes);
  if (notes.length) {
    const notesHeading = document.createElement('strong');
    notesHeading.className = 'fd-update-summary-heading';
    notesHeading.textContent = 'Novidades';
    const summary = document.createElement('ul');
    summary.id = 'fd-update-summary';
    summary.className = 'fd-update-summary';
    for (const note of notes) {
      const item = document.createElement('li');
      item.textContent = note;
      summary.append(item);
    }
    dialog.setAttribute('aria-describedby', summary.id);
    dialog.append(notesHeading, summary);
  }
  dialog.append(progressArea, actions, fallback);
  overlay.append(dialog);
  document.body.append(overlay);
  document.body.classList.add('fd-update-open');

  let pollTimer = null;
  let currentPhase = 'idle';

  function showError(text) {
    currentPhase = 'error';
    progressArea.hidden = false;
    progress.hidden = true;
    message.textContent = text || 'Não foi possível baixar a atualização. Tente novamente.';
    details.textContent = '';
    download.disabled = false;
    download.textContent = 'Tentar novamente';
    fallback.hidden = false;
  }

  function renderDownload(update) {
    if (!update || update.phase === 'idle') return;
    currentPhase = update.phase;
    progressArea.hidden = false;
    if (update.phase === 'error') {
      showError(update.error);
      return;
    }
    if (update.phase === 'complete') {
      progress.hidden = false;
      progress.value = 100;
      message.textContent = update.openError
        ? 'Download concluído, mas não foi possível abrir o instalador. Tente reabri-lo.'
        : update.platform === 'darwin'
          ? 'Download concluído! Na janela que acabou de abrir, arraste o ícone do FaderDeck para a pasta Aplicativos e clique em Substituir para concluir a atualização.'
          : 'Download concluído! O FaderDeck será fechado automaticamente. Confirme o instalador para concluir a atualização.';
      details.textContent = update.openError || '';
      download.disabled = false;
      download.textContent = update.platform === 'darwin' ? 'Reabrir DMG' : 'Reabrir instalador';
      fallback.hidden = !update.openError;
      return;
    }
    progress.hidden = false;
    if (Number.isFinite(update.percent)) progress.value = update.percent;
    else progress.removeAttribute('value');
    message.textContent = Number.isFinite(update.percent)
      ? `Baixando atualização: ${update.percent}%`
      : 'Baixando atualização…';
    details.textContent = `${formatBytes(update.received)}${update.total ? ` de ${formatBytes(update.total)}` : ''} · ${formatBytes(update.bytesPerSecond)}/s`;
    download.disabled = true;
    download.textContent = 'Baixando…';
    fallback.hidden = true;
  }

  async function pollDownload() {
    try {
      const update = await window.faderDeckUpdate.status();
      if (!overlay.isConnected) return;
      renderDownload(update);
      if (update.phase === 'downloading') pollTimer = setTimeout(pollDownload, 400);
    } catch {
      if (overlay.isConnected) showError('Não foi possível acompanhar o download.');
    }
  }

  download.addEventListener('click', async () => {
    if (!window.faderDeckUpdate) {
      showError('O download integrado está disponível no aplicativo desktop.');
      return;
    }
    try {
      if (currentPhase === 'complete') {
        await window.faderDeckUpdate.open();
        details.textContent = '';
        return;
      }
      renderDownload(await window.faderDeckUpdate.start());
      await pollDownload();
    } catch {
      if (currentPhase === 'complete') {
        details.textContent = 'Não foi possível abrir o instalador. Tente novamente.';
        fallback.hidden = false;
      } else showError('Não foi possível iniciar o download. Tente novamente.');
    }
  });
  if (window.faderDeckUpdate) pollDownload();

  function closeModal(dismissed, force = false) {
    if (mandatory && !force) return;
    if (dismissed) pendingUpdate = null;
    overlay.remove();
    document.body.classList.remove('fd-update-open');
    document.removeEventListener('keydown', onKey);
    if (pollTimer) clearTimeout(pollTimer);
    updateOverlay = null;
    updateMandatory = false;
    closeUpdateModal = null;
  }

  function onKey(event) {
    if (event.key === 'Escape' && !mandatory) closeModal(true);
  }
  closeUpdateModal = closeModal;
  document.addEventListener('keydown', onKey);
  download.focus();
}

async function checkForApplicationUpdate() {
  try {
    const response = await window.faderDeckApiFetch('/api/app/update-status', {
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`Falha HTTP ${response.status}`);
    pendingUpdate = await response.json();
    if (pendingUpdate.updateAvailable !== true) return;
    if (typeof window.__fdGetAccountStatus !== 'function') {
      return;
    }
    const account = await window.__fdGetAccountStatus(true);
    accountAllowed = isAccountAllowed(account);
    accountCheckComplete = true;
    showPendingUpdate();
  } catch (error) {
    console.warn('Não foi possível verificar a atualização:', error);
  } finally {
    window.__fdUpdateCheckPending = false;
  }
}

function initializeUpdateCheck() {
  new MutationObserver(showPendingUpdate).observe(document.body, { childList: true });
  checkForApplicationUpdate();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeUpdateCheck, { once: true });
} else {
  initializeUpdateCheck();
}
