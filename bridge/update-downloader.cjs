'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createReadStream, createWriteStream } = require('node:fs');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createHash } = require('node:crypto');

const MAX_BYTES = 2 * 1024 * 1024 * 1024;
const ALLOWED_HOSTS = new Set([
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);

function installerUrl(value, version, platform) {
  if (typeof value !== 'string')
    throw new Error('Instalador oficial compatível não encontrado nesta versão.');
  const url = new URL(value);
  const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const filename = segments[5];
  const validName =
    platform === 'darwin'
      ? /^FaderDeck-Mac(?:-(?:arm64|x64|Monterey-Intel))?\.dmg$/.test(filename || '')
      : platform === 'win32' && filename === 'FaderDeck-Windows-Setup.exe';
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.username ||
    url.password ||
    url.port ||
    segments.length !== 6 ||
    segments.slice(0, 4).join('/') !== 'Paylo4002ansatsu/FaderDeck/releases/download' ||
    segments[4].replace(/^v/i, '') !== version ||
    !validName
  ) {
    throw new Error('Instalador oficial compatível não encontrado nesta versão.');
  }
  return { url: url.toString(), filename };
}

async function fetchInstaller(url, fetchImpl) {
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const target = new URL(url);
    if (
      target.protocol !== 'https:' ||
      target.username ||
      target.password ||
      target.port ||
      !ALLOWED_HOSTS.has(target.hostname)
    ) {
      throw new Error('O endereço de download não é confiável.');
    }
    const response = await fetchImpl(target.toString(), {
      redirect: 'manual',
      signal: AbortSignal.timeout(10 * 60 * 1000),
      headers: { 'User-Agent': 'FaderDeck-Updater', 'Accept-Encoding': 'identity' },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Redirecionamento de download inválido.');
      url = new URL(location, target).toString();
      continue;
    }
    if (!response.ok || !response.body)
      throw new Error(`Não foi possível baixar o instalador (HTTP ${response.status}).`);
    return response;
  }
  throw new Error('Muitos redirecionamentos no download.');
}

function createUpdateDownloader({
  getUpdateStatus,
  tempDir,
  openPath,
  fetchImpl = fetch,
  platform = process.platform,
  now = Date.now,
}) {
  let state = { phase: 'idle', platform };
  let installerPath = null;
  let installerDigest = null;
  let job = null;

  function status() {
    return { ...state };
  }

  async function open() {
    if (!installerPath || !installerDigest)
      throw new Error('O instalador ainda não está disponível.');
    const file = installerPath;
    const digest = installerDigest;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    if (`sha256:${hash.digest('hex')}` !== digest) {
      await fs.unlink(file);
      if (installerPath === file) {
        installerPath = null;
        installerDigest = null;
      }
      throw new Error('O instalador não passou na verificação de integridade.');
    }
    if (installerPath !== file || installerDigest !== digest)
      throw new Error('O instalador mudou durante a verificação.');
    const error = await openPath(file);
    if (error) throw new Error(`Não foi possível abrir o instalador: ${error}`);
  }

  async function download() {
    let directory;
    let file;
    let temporaryFile;
    try {
      const update = await getUpdateStatus();
      if (!update?.updateAvailable) throw new Error('Não há uma atualização disponível.');
      const selected = installerUrl(update.downloadUrl, update.latestVersion, platform);
      if (
        typeof update.downloadDigest !== 'string' ||
        !/^sha256:[a-f0-9]{64}$/i.test(update.downloadDigest)
      )
        throw new Error('A verificação do instalador é inválida.');
      const response = await fetchInstaller(selected.url, fetchImpl);
      const lengthHeader = response.headers.get('content-length');
      const total = lengthHeader === null ? null : Number(lengthHeader);
      if (total !== null && (!Number.isSafeInteger(total) || total <= 0 || total > MAX_BYTES))
        throw new Error('O tamanho do instalador é inválido.');
      directory = await fs.mkdtemp(path.join(tempDir, 'faderdeck-update-'));
      file = path.join(directory, selected.filename);
      temporaryFile = `${file}.part`;
      let received = 0;
      const hash = createHash('sha256');
      const started = now();
      const progress = new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length;
          hash.update(chunk);
          if (received > MAX_BYTES || (total !== null && received > total)) {
            callback(new Error('O instalador ultrapassou o tamanho esperado.'));
            return;
          }
          const elapsed = Math.max((now() - started) / 1000, 0.001);
          state = {
            phase: 'downloading',
            platform,
            received,
            total,
            percent: total ? Math.min(99, Math.floor((received / total) * 100)) : null,
            bytesPerSecond: Math.round(received / elapsed),
          };
          callback(null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(response.body),
        progress,
        createWriteStream(temporaryFile, { flags: 'wx', mode: 0o600 }),
      );
      if (!received || (total !== null && received !== total))
        throw new Error('O download foi interrompido antes de terminar.');
      if (`sha256:${hash.digest('hex')}` !== update.downloadDigest.toLowerCase())
        throw new Error('O instalador baixado não passou na verificação de integridade.');
      await fs.rename(temporaryFile, file);
      temporaryFile = null;
      installerPath = file;
      installerDigest = update.downloadDigest.toLowerCase();
      state = {
        phase: 'complete',
        platform,
        received,
        total: total ?? received,
        percent: 100,
        bytesPerSecond: 0,
      };
      try {
        await open();
      } catch (error) {
        state = { ...state, openError: error.message };
      }
    } catch (error) {
      for (const candidate of [temporaryFile, file].filter(Boolean))
        await fs.unlink(candidate).catch((cleanupError) => {
          if (cleanupError.code !== 'ENOENT')
            console.error('Não foi possível limpar o download:', cleanupError);
        });
      if (directory)
        await fs
          .rmdir(directory)
          .catch((cleanupError) =>
            console.error('Não foi possível limpar a pasta temporária:', cleanupError),
          );
      state = { phase: 'error', platform, error: error.message };
    } finally {
      job = null;
    }
  }

  function start() {
    if (job) return status();
    installerPath = null;
    installerDigest = null;
    state = {
      phase: 'downloading',
      platform,
      received: 0,
      total: null,
      percent: 0,
      bytesPerSecond: 0,
    };
    job = download();
    return status();
  }

  return { start, status, open };
}

module.exports = { createUpdateDownloader, installerUrl };
