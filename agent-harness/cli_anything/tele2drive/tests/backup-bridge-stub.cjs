'use strict';

// Inject controlled engine and backup outcomes into the real CLI protocol.
// Separate Node tests cover the production format and upload/restore functions.
const Module = require('node:module');
const path = require('node:path');
const originalLoad = Module._load;

class EngineFixture {
  constructor({ config }) { this.config = config; }
  state() { return { status: 'conectado', sync: {} }; }
  async checkpointIndex() {
    if (this.failCheckpoint) throw new Error('Synthetic Telegram index upload failed');
  }
}

async function createBackup({ engine, kind, source, remote, passphrase, signal, onProgress }) {
  if (remote === '/redact.t2dbackup') throw new Error(`Synthetic failure with ${passphrase}`);
  if (remote === '/checkpoint.t2dbackup') engine.failCheckpoint = true;
  onProgress?.({ phase: 'uploading', bytes: 512 });
  if (remote === '/cancel.t2dbackup') {
    await new Promise((_, reject) => {
      const onAbort = () => reject(new Error('Backup cancelled when the frontend closed.'));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  return {
    kind,
    remote,
    source,
    bytes: 512,
    passphraseInherited: Object.hasOwn(process.env, 'T2D_BACKUP_PASSWORD'),
  };
}

async function restoreBackup({ remote, destination }) {
  return { kind: 'image', remote, destination, bytes: 512 };
}

Module._load = function load(request, parent, ...rest) {
  if (parent && path.basename(parent.filename) === 'cli-backend.js') {
    if (request === './engine') return { Engine: EngineFixture };
    if (request === './backup') return { createBackup, restoreBackup };
  }
  return originalLoad.call(this, request, parent, ...rest);
};
