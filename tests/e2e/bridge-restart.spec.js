'use strict';

const { test, expect, devices } = require('@playwright/test');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test.use({ ...devices['iPhone 13'], serviceWorkers: 'block' });

test('mobile reconnects after a full bridge restart without scanning again', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-restart-e2e-'));
  const children = [];
  const program = `
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function (name, parent, isMain) {
      if (name === '@julusian/midi') return {
        Output: class { getPortCount() { return 0; } openVirtualPort() {} closePort() {} },
        Input: class { getPortCount() { return 0; } closePort() {} },
      };
      if (name === './bridge/entitlement-service.cjs') return {
        createEntitlementService: () => ({ getEntitlement: async () => ({ allowed: true }) }),
      };
      return load.call(this, name, parent, isMain);
    };
    const bridge = require('./server.cjs');
    bridge.start(0).then(() => process.send({
      url: bridge.mobileUrl(), port: bridge.getLanPort(),
    })).catch((error) => { process.send({ error: error.message }); process.disconnect(); });
    process.on('message', async () => {
      try {
        await bridge.shutdown();
        process.send({ stopped: true }, () => process.disconnect());
      } catch (error) {
        process.send({ error: error.message }, () => process.disconnect());
      }
    });
  `;
  async function start(port) {
    const child = spawn(process.execPath, ['-e', program], {
      cwd: path.resolve(__dirname, '../..'),
      env: {
        ...process.env,
        FADERDECK_DATA_DIR: directory,
        FADER_BRIDGE_LAN_PORT: String(port),
      },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    children.push(child);
    const message = await new Promise((resolve, reject) => {
      child.once('message', resolve);
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`Bridge exited before startup: ${code}`)));
    });
    expect(message.error).toBeUndefined();
    return { child, ...message };
  }
  async function stop(child) {
    const message = new Promise((resolve) => child.once('message', resolve));
    const exit = new Promise((resolve) => child.once('exit', resolve));
    child.send('stop');
    expect(await message).toEqual({ stopped: true });
    expect(await exit).toBe(0);
  }
  try {
    const first = await start(0);
    test.skip(new URL(first.url).hostname === '127.0.0.1', 'Nenhuma interface LAN disponível.');
    await page.goto(first.url);
    await expect(page.locator('.fd-mobile-status')).toHaveText('Conectado');
    await stop(first.child);
    await expect(page.locator('.fd-mobile-status')).toHaveText('Reconectando ao FaderDeck...');
    const second = await start(first.port);
    expect(second.port).toBe(first.port);
    expect(second.url).toBe(first.url);
    await expect(page.locator('.fd-mobile-status')).toHaveText('Conectado', { timeout: 10000 });
    await stop(second.child);
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
