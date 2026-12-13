'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createUpdateDownloader, installerUrl } = require('../bridge/update-downloader.cjs');

const url =
  'https://github.com/Paylo4002ansatsu/FaderDeck/releases/download/1.0.10/FaderDeck-Mac.dmg';
const digestOf = (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const update = {
  updateAvailable: true,
  latestVersion: '1.0.10',
  downloadUrl: url,
  downloadDigest: digestOf('file'),
};

async function until(predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('Timed out waiting for download');
}

async function fixture(t, options = {}) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'faderdeck-updater-test-'));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const opened = [];
  const downloader = createUpdateDownloader({
    tempDir,
    platform: 'darwin',
    getUpdateStatus: async () => update,
    openPath: async (file) => {
      opened.push(file);
      return '';
    },
    ...options,
  });
  return { downloader, opened, tempDir };
}

test('downloads with progress, verifies integrity and opens the completed installer', async (t) => {
  let finish;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('hello'));
      finish = () => {
        controller.enqueue(new TextEncoder().encode('world'));
        controller.close();
      };
    },
  });
  const digest = createHash('sha256').update('helloworld').digest('hex');
  const { downloader, opened } = await fixture(t, {
    getUpdateStatus: async () => ({ ...update, downloadDigest: `sha256:${digest}` }),
    fetchImpl: async () => new Response(body, { headers: { 'content-length': '10' } }),
  });
  assert.equal(downloader.start().phase, 'downloading');
  await until(() => downloader.status().received === 5);
  assert.equal(downloader.status().percent, 50);
  finish();
  await until(() => downloader.status().phase === 'complete' && opened.length === 1);
  assert.equal(downloader.status().percent, 100);
  assert.equal(await fs.readFile(opened[0], 'utf8'), 'helloworld');
  await downloader.open();
  assert.equal(opened.length, 2);
});

test('reports truncated or corrupted downloads and allows retry', async (t) => {
  let attempts = 0;
  const { downloader, opened } = await fixture(t, {
    getUpdateStatus: async () => ({
      ...update,
      downloadDigest: `sha256:${createHash('sha256').update('good').digest('hex')}`,
    }),
    fetchImpl: async () => {
      attempts++;
      return new Response(attempts === 1 ? 'bad!' : 'good', {
        headers: { 'content-length': '4' },
      });
    },
  });
  downloader.start();
  await until(() => downloader.status().phase === 'error');
  assert.match(downloader.status().error, /integridade/);
  assert.equal(opened.length, 0);
  downloader.start();
  await until(() => downloader.status().phase === 'complete' && opened.length === 1);
  assert.equal(attempts, 2);
});

test('rejects untrusted installer URLs and redirects before opening anything', async (t) => {
  assert.throws(() => installerUrl('https://example.com/FaderDeck-Mac.dmg', '1.0.10', 'darwin'));
  assert.throws(() => installerUrl(url, '1.0.11', 'darwin'));
  const { downloader, opened } = await fixture(t, {
    fetchImpl: async () =>
      new Response(null, { status: 302, headers: { location: 'https://example.com/file' } }),
  });
  downloader.start();
  await until(() => downloader.status().phase === 'error');
  assert.match(downloader.status().error, /não é confiável/);
  assert.equal(opened.length, 0);
});

test('keeps a completed installer available when opening it fails', async (t) => {
  const { downloader } = await fixture(t, {
    openPath: async () => 'sistema indisponível',
    fetchImpl: async () => new Response('file', { headers: { 'content-length': '4' } }),
  });
  downloader.start();
  await until(() => Boolean(downloader.status().openError));
  assert.equal(downloader.status().phase, 'complete');
  await assert.rejects(downloader.open(), /sistema indisponível/);
});

test('rejects incomplete transfers and opens the Windows installer on success', async (t) => {
  let attempts = 0;
  const { downloader, opened } = await fixture(t, {
    platform: 'win32',
    getUpdateStatus: async () => ({
      ...update,
      downloadDigest: digestOf('abcd'),
      downloadUrl:
        'https://github.com/Paylo4002ansatsu/FaderDeck/releases/download/1.0.10/FaderDeck-Windows-Setup.exe',
    }),
    fetchImpl: async () => {
      attempts++;
      return new Response(attempts === 1 ? 'ab' : 'abcd', {
        headers: { 'content-length': '4' },
      });
    },
  });
  downloader.start();
  await until(() => downloader.status().phase === 'error');
  assert.match(downloader.status().error, /interrompido/);
  downloader.start();
  await until(() => downloader.status().phase === 'complete' && opened.length === 1);
  assert.equal(path.basename(opened[0]), 'FaderDeck-Windows-Setup.exe');
});

test('rejects missing and malformed digests before downloading', async (t) => {
  for (const digest of [undefined, 'sha256:wrong']) {
    const { downloader, opened } = await fixture(t, {
      getUpdateStatus: async () => ({ ...update, downloadDigest: digest }),
      fetchImpl: async () => assert.fail('download without a digest'),
    });
    downloader.start();
    await until(() => downloader.status().phase === 'error');
    assert.match(downloader.status().error, /verificação/);
    assert.equal(opened.length, 0);
  }
});

test('rejects and removes an installer modified after download', async (t) => {
  const { downloader, opened } = await fixture(t, {
    fetchImpl: async () => new Response('file', { headers: { 'content-length': '4' } }),
  });
  downloader.start();
  await until(() => downloader.status().phase === 'complete' && opened.length === 1);
  await fs.writeFile(opened[0], 'tampered');
  await assert.rejects(downloader.open(), /integridade/);
  await assert.rejects(fs.stat(opened[0]), { code: 'ENOENT' });
  assert.equal(opened.length, 1);
});
