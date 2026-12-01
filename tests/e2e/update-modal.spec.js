'use strict';

/* global window */
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { createUpdateChecker } = require('../../bridge/update-checker.cjs');

test('an update dismissed previously appears again when the panel opens', async ({ page }) => {
  await page.route('**/api/app/update-status', (route) =>
    route.fulfill({
      json: { updateAvailable: true, latestVersion: '1.2.0', currentVersion: '1.0.7' },
    }),
  );
  await page.goto('/');
  await page.evaluate(() => {
    sessionStorage.setItem('faderdeck-update-dismissed:1.2.0', 'true');
  });
  for (let opening = 0; opening < 2; opening += 1) {
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.evaluate(() => {
      window.faderDeckApiFetch = window.fetch.bind(window);
      window.__fdGetAccountStatus = async () => ({
        session: { authenticated: true },
        entitlement: { allowed: true },
      });
    });
    await page.addScriptTag({ path: path.resolve(__dirname, '../../client/update-modal.js') });
    await expect(page.locator('.fd-update-overlay')).toBeVisible();
    await page.getByRole('button', { name: 'Continuar na versão atual' }).click();
    if (opening === 0) await page.reload();
  }
});

test('an update waits for a later successful account event', async ({ page }) => {
  await page.route('**/api/app/update-status', (route) =>
    route.fulfill({
      json: { updateAvailable: true, latestVersion: '1.2.0', currentVersion: '1.0.7' },
    }),
  );
  await page.goto('/');
  await page.setContent('<!doctype html><html><body></body></html>');
  await page.evaluate(() => {
    window.faderDeckApiFetch = window.fetch.bind(window);
  });
  await page.addScriptTag({ path: path.resolve(__dirname, '../../client/update-modal.js') });
  await expect.poll(() => page.evaluate(() => window.__fdUpdateCheckPending)).toBe(false);
  await expect(page.locator('.fd-update-overlay')).toHaveCount(0);
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('faderdeck:account-status', {
        detail: { session: { authenticated: true }, entitlement: { allowed: true } },
      }),
    );
  });
  await expect(page.locator('.fd-update-overlay')).toBeVisible();
});

test('desktop update modal only shows explicit friendly notes and permits continuing', async ({
  page,
}) => {
  const checker = createUpdateChecker({
    currentVersion: '1.0.7',
    fetchImpl: async () => ({
      ok: true,
      json: async () => [
        {
          tag_name: '1.2.0',
          name: 'FaderDeck',
          body: '### Correções & Arquitetura\n- Alteração interna.\n**Full Changelog**: https://github.com/example',
          html_url: 'https://github.com/Paylo4002ansatsu/FaderDeck/releases/latest',
          assets: [],
        },
        {
          tag_name: '1.1.0',
          body: '### Correções & Arquitetura\n- Outra alteração interna.',
          html_url: 'https://github.com/Paylo4002ansatsu/FaderDeck/releases/tag/v1.1.0',
          assets: [],
        },
      ],
    }),
  });
  const status = await checker.checkForUpdate();
  await page.route('**/api/app/update-status', (route) =>
    route.fulfill({
      json: status,
    }),
  );
  await page.goto('/');
  await page.setContent(
    '<!doctype html><html><head></head><body><main>Faders</main></body></html>',
  );
  await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
  await page.evaluate(() => {
    window.__fdGetAccountStatus = async () => ({
      session: { authenticated: true },
      entitlement: { allowed: true, kind: 'trial' },
    });
  });
  await page.addScriptTag({ path: path.resolve(__dirname, '../../client/update-modal.js') });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('NOVA VERSÃO DISPONÍVEL')).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'FaderDeck 1.2.0' })).toBeVisible();
  await expect(dialog.getByText('Versão atual: 1.0.7')).toBeVisible();
  await expect(dialog.locator('.fd-update-summary')).toHaveCount(0);
  await expect(dialog).not.toContainText('GitHub');
  await expect(dialog).not.toContainText('Alteração interna');
  await dialog.getByRole('button', { name: 'Continuar na versão atual' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Faders')).toBeVisible();
});

test('desktop update modal renders highlights from all pending releases', async ({ page }) => {
  const changelog = fs.readFileSync(path.resolve(__dirname, '../../CHANGELOG.md'), 'utf8');
  const checker = createUpdateChecker({
    currentVersion: '1.0.7',
    fetchImpl: async () => ({
      ok: true,
      json: async () => [
        {
          tag_name: '1.0.8',
          body: changelog + '\n**Full Changelog**: https://github.com/example',
          html_url: 'https://github.com/Paylo4002ansatsu/FaderDeck/releases/latest',
          assets: [],
        },
        {
          tag_name: '1.0.9',
          body: '### Destaques para você\n- Novos controles para suas músicas.\n- Organize seus faders com mais facilidade.\n### Correções & Arquitetura\n- Interno',
          html_url: 'https://github.com/Paylo4002ansatsu/FaderDeck/releases/tag/v1.0.9',
          assets: [],
        },
      ],
    }),
  });
  const status = await checker.checkForUpdate();
  await page.route('**/api/app/update-status', (route) => route.fulfill({ json: status }));
  await page.goto('/');
  await page.setContent('<!doctype html><html><body><main>Faders</main></body></html>');
  await page.addScriptTag({ content: 'window.faderDeckApiFetch = window.fetch.bind(window)' });
  await page.evaluate(() => {
    window.__fdGetAccountStatus = async () => ({
      session: { authenticated: true },
      entitlement: { allowed: true, kind: 'license' },
    });
  });
  await page.addScriptTag({ path: path.resolve(__dirname, '../../client/update-modal.js') });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'FaderDeck 1.0.9' })).toBeVisible();
  const items = dialog.locator('.fd-update-summary li');
  await expect(items).toHaveText([
    'Novos controles para suas músicas.',
    'Organize seus faders com mais facilidade.',
    'Encontre seus faders na mesma ordem no Modo Palco.',
    'Toque no Modo Palco sem avisos cobrindo seus controles.',
  ]);
  await expect(dialog).not.toContainText('Arquitetura');
  await expect(dialog).not.toContainText('Full Changelog');
  await expect(dialog.locator('.fd-update-summary a')).toHaveCount(0);
});

test('download progress, completion and reopening stay in the desktop modal', async ({ page }) => {
  await page.route('**/api/app/update-status', (route) =>
    route.fulfill({
      json: {
        updateAvailable: true,
        latestVersion: '1.0.10',
        currentVersion: '1.0.9',
        releaseUrl: 'https://github.com/Paylo4002ansatsu/FaderDeck/releases/latest',
        releaseNotes:
          '## 1.0.10\n### Destaques para você\n- **Faders** mais largos.\n- Cache do cliente e testes de regressão.\n### Correções & Arquitetura\n- Migrations.',
      },
    }),
  );
  await page.goto('/');
  await page.setContent('<!doctype html><html><body></body></html>');
  await page.evaluate(() => {
    window.faderDeckApiFetch = window.fetch.bind(window);
    window.__fdGetAccountStatus = async () => ({
      session: { authenticated: true },
      entitlement: { allowed: true },
    });
    window.testUpdateState = { phase: 'idle' };
    window.testOpenCount = 0;
    window.faderDeckUpdate = {
      start: async () => {
        window.testUpdateState = {
          phase: 'downloading',
          platform: 'darwin',
          percent: 50,
          received: 1024,
          total: 2048,
          bytesPerSecond: 1024,
        };
        return window.testUpdateState;
      },
      status: async () => window.testUpdateState,
      open: async () => {
        window.testOpenCount += 1;
      },
    };
  });
  await page.addScriptTag({ path: path.resolve(__dirname, '../../client/update-modal.js') });
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.fd-update-summary li')).toHaveText(['Faders mais largos.']);
  await expect(dialog).not.toContainText(/#|cache|regressão|migrations/i);
  await dialog.getByRole('button', { name: 'Atualizar agora' }).click();
  await expect(dialog.getByText('Baixando atualização: 50%')).toBeVisible();
  await expect(dialog.getByText('1.0 KB de 2.0 KB · 1.0 KB/s')).toBeVisible();
  await expect(dialog.locator('progress')).toHaveAttribute('value', '50');
  await page.evaluate(() => {
    window.testUpdateState = { phase: 'complete', platform: 'darwin', percent: 100 };
  });
  await expect(dialog.locator('progress')).toHaveAttribute('value', '100');
  await expect(dialog.getByText(/arraste o ícone do FaderDeck/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Reabrir DMG' }).click();
  expect(await page.evaluate(() => window.testOpenCount)).toBe(1);
});

test('download failure offers retry and the release page', async ({ page }) => {
  await page.route('**/api/app/update-status', (route) =>
    route.fulfill({
      json: {
        updateAvailable: true,
        latestVersion: '1.0.10',
        currentVersion: '1.0.9',
        releaseUrl: 'https://github.com/Paylo4002ansatsu/FaderDeck/releases/latest',
      },
    }),
  );
  await page.goto('/');
  await page.setContent('<!doctype html><html><body></body></html>');
  await page.evaluate(() => {
    window.faderDeckApiFetch = window.fetch.bind(window);
    window.__fdGetAccountStatus = async () => ({
      session: { authenticated: true },
      entitlement: { allowed: true },
    });
    window.testUpdateState = { phase: 'idle' };
    window.testAttempts = 0;
    window.faderDeckUpdate = {
      start: async () => {
        window.testAttempts += 1;
        window.testUpdateState =
          window.testAttempts === 1
            ? { phase: 'error', error: 'Conexão interrompida.' }
            : { phase: 'complete', platform: 'win32', percent: 100 };
        return window.testUpdateState;
      },
      status: async () => window.testUpdateState,
      open: async () => {},
    };
  });
  await page.addScriptTag({ path: path.resolve(__dirname, '../../client/update-modal.js') });
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Atualizar agora' }).click();
  await expect(dialog.getByText('Conexão interrompida.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Tentar novamente' })).toBeVisible();
  await expect(dialog.getByRole('link', { name: /página de download/ })).toHaveAttribute(
    'href',
    'https://github.com/Paylo4002ansatsu/FaderDeck/releases/latest',
  );
  await dialog.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(dialog.getByText(/FaderDeck será fechado automaticamente/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Reabrir instalador' })).toBeVisible();
});
