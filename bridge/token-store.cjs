'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');

function createTokenStore(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0)
    throw new TypeError('filePath must be a non-empty string');

  function write(token) {
    const temporary = `${filePath}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporary, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.chmodSync(temporary, 0o600);
      fs.renameSync(temporary, filePath);
    } catch (error) {
      try {
        fs.unlinkSync(temporary);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT')
          console.error(
            'Não foi possível remover o arquivo temporário de pareamento:',
            cleanupError,
          );
      }
      throw error;
    }
  }

  function loadOrCreate() {
    let saved;
    try {
      saved = fs.readFileSync(filePath, 'utf8').trim();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const token = crypto.randomBytes(16).toString('hex');
      write(token);
      return token;
    }
    if (!/^[a-f0-9]{32}$/i.test(saved))
      throw new Error('O código de pareamento salvo é inválido. Restaure o arquivo de backup.');
    fs.chmodSync(filePath, 0o600);
    return saved;
  }

  function rotate() {
    const token = crypto.randomBytes(16).toString('hex');
    write(token);
    return token;
  }

  return { loadOrCreate, rotate };
}

module.exports = { createTokenStore };
