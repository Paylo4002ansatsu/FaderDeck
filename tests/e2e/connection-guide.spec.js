'use strict';

/* global document */
const { test, expect } = require('@playwright/test');
const http = require('node:http');
const path = require('node:path');
const { createHttpHandler } = require('../../bridge/http-router.cjs');

test('connection guide supports both phones, keyboard tabs, and direct links', async ({ page }) => {
  await page.goto('/guia/');
  const iphone = page.getByRole('tab', { name: 'iPhone iOS' });
  const android = page.getByRole('tab', { name: 'Android' });
  await expect(iphone).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Cabo USB' })).toBeVisible();
  await expect(page.getByText('Permitir a Outros Conectar')).toBeVisible();
  await iphone.focus();
  await page.keyboard.press('ArrowRight');
  await expect(android).toBeFocused();
  await expect(android).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Ancoragem USB').first()).toBeVisible();
  await expect(page.getByText('Permitir a Outros Conectar')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Wi-Fi · rede local' })).toBeVisible();
  await page.reload();
  await expect(android).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Android', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Solução rápida de problemas' })).toBeVisible();
});

for (const width of [320, 375, 1280]) {
  test(`connection guide images and layout fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/guia/');
    for (const selector of [
      'img[src$="ios-acesso-pessoal.png"]',
      '#iphone img[src$="faderdeck-modal-usb.png"]',
      '#iphone img[src$="faderdeck-modal-wifi.png"]',
    ]) {
      const image = page.locator(selector);
      await image.scrollIntoViewIfNeeded();
      await expect(image).toHaveJSProperty('complete', true);
      expect(await image.evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
    }
    await page.getByRole('tab', { name: 'Android' }).click();
    const androidImage = page.locator('img[src$="android-ancoragem-usb.png"]');
    await androidImage.scrollIntoViewIfNeeded();
    await expect(androidImage).toHaveJSProperty('complete', true);
    expect(await androidImage.evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  });
}

test('guide content remains available without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:4173/guia/');
    await expect(page.getByRole('heading', { name: 'iPhone · iOS' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Android', exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('installed quick guide loads in a same-origin frame and links to the site', async ({
  page,
}) => {
  const server = http.createServer(
    createHttpHandler({
      clientDir: path.resolve(__dirname, '../../client'),
    }),
  );
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/guia-midi-windows.html`);
    await page.setContent('<iframe title="Guia rápido" src="/guia-midi-windows.html"></iframe>');
    const guide = page.frameLocator('iframe[title="Guia rápido"]');
    await expect(guide.getByRole('heading', { name: /loopMIDI ao primeiro/ })).toBeVisible();
    await expect(
      guide.getByRole('link', { name: 'Conectar celular', exact: true }),
    ).toHaveAttribute('href', 'https://faderdeck.com.br/guia/');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('site navigation links to the dedicated connection guide', async ({ page }) => {
  await page.goto('/');
  await page
    .getByRole('navigation', { name: 'Navegação principal' })
    .getByRole('link', {
      name: 'Conectar celular',
    })
    .click();
  await expect(page).toHaveURL(/\/guia\/$/);
  await expect(page.getByRole('heading', { name: /Seu celular/ })).toBeVisible();
});
