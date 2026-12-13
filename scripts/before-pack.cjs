'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const obfuscator = require('javascript-obfuscator');
const { prepareBuild } = require('./prepare-build.cjs');
const { version } = require('../package.json');

module.exports = async function beforePack() {
  prepareBuild();
  const root = path.join(__dirname, '..');
  const target = path.join(root, '.faderdeck-build', 'bridge');
  fs.mkdirSync(target, { recursive: true });
  const seed = createHash('sha256').update(version).digest().readUInt32BE();
  for (const name of [
    'supabase-client.cjs',
    'http-router.cjs',
    'websocket-gateway.cjs',
    'machine-id.cjs',
    'entitlement-service.cjs',
    'entitlement-signature.cjs',
    'update-downloader.cjs',
  ]) {
    const source = fs.readFileSync(path.join(root, 'bridge', name), 'utf8');
    const result = obfuscator.obfuscate(source, {
      compact: true,
      target: 'node',
      seed,
      controlFlowFlattening: false,
      identifierNamesGenerator: 'hexadecimal',
      renameGlobals: false,
    });
    fs.writeFileSync(path.join(target, name), result.getObfuscatedCode());
  }
};
