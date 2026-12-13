'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

app.disableHardwareAcceleration();

async function probe() {
  const { render } = await import('./app.js');
  const api = window.api;
  const el = (id) => document.getElementById(id);
  const visible = (id) => !el(id).classList.contains('oculto');
  const tick = () => new Promise((resolve) => setTimeout(resolve, 30));
  const password = 'Fixture passphrase';
  const backupPath = '/documents.t2dbackup';
  const out = {};
  const base = {
    status: 'conectado', hasApi: true, variante: 'public', platform: 'linux', log: [], activity: [],
    stats: { bytes: 0, files: 0, dirs: 0 }, freeLetters: [], webdav: { url: 'http://127.0.0.1:4200/' }, backupState: null,
  };
  render(base);
  document.querySelector('.nav[data-tela="backups"]').click();
  out.screen = visible('telaBackups');
  api.__setResposta('chooseBackupPath', { ok: true, data: '/fixture/documents' });
  el('backupChooseFolder').click();
  await tick();
  el('backupRemote').value = backupPath;
  el('backupPassphrase').value = password;
  el('backupConfirmPassphrase').value = 'Different fixture passphrase';
  el('backupForm').requestSubmit();
  out.mismatch = visible('backupError') && /do not match/.test(el('backupError').textContent);
  out.invalidSkippedIpc = !api.__chamadas().some((call) => call.canal === 'runBackup');

  el('backupConfirmPassphrase').value = password;
  api.__holdResponse('runBackup');
  el('backupForm').requestSubmit();
  api.__emitBackup({ operation: 'files', phase: 'uploading', bytes: 2048 });
  const filesRequest = api.__chamadas().find((call) => call.canal === 'runBackup')?.args[0];
  out.uploading = {
    operation: filesRequest?.operation, source: filesRequest?.source, remote: filesRequest?.remote,
    passphraseForwarded: filesRequest?.passphrase === password, cleared: el('backupPassphrase').value === '' && el('backupConfirmPassphrase').value === '',
    fieldsLocked: el('backupFields').disabled, cancel: visible('backupCancel'), progress: visible('backupProgress'), signedOutLocked: el('btSair').disabled,
    bytes: el('backupProgressBytes').textContent,
  };
  const pending = { operation: 'files', phase: 'index-pending', remote: backupPath, bytes: 2048, skipped: 1, files: 2 };
  api.__emitBackup(pending);
  api.__resolveResponse('runBackup', { ok: true, data: pending });
  await tick();
  out.pending = visible('backupRetryIndex') && /still needs to be saved/.test(el('backupStatusText').textContent);
  out.skipped = el('backupProgressBytes').textContent.includes('1 entry skipped');
  const saved = { ...pending, phase: 'done' };
  api.__setResposta('retryBackupIndex', { ok: true, data: saved });
  el('backupRetryIndex').click();
  await tick();
  out.saved = !visible('backupRetryIndex') && el('backupStatusText').textContent.includes(backupPath);

  el('backupMode').value = 'image';
  el('backupMode').dispatchEvent(new Event('change'));
  out.imageHint = el('backupSourceHint').textContent.includes('OS recovery tool');
  api.__setResposta('chooseBackupPath', { ok: true, data: '/fixture/system image.img' });
  el('backupChooseFile').click();
  await tick();
  el('backupPassphrase').value = password;
  el('backupConfirmPassphrase').value = password;
  api.__limparChamadas();
  api.__holdResponse('runBackup');
  el('backupForm').requestSubmit();
  api.__emitBackup({ operation: 'image', phase: 'uploading', bytes: 1024 });
  const imageRequest = api.__chamadas().find((call) => call.canal === 'runBackup')?.args[0];
  el('backupCancel').click();
  api.__emitBackup({ operation: 'image', phase: 'cancelling' });
  api.__resolveResponse('runBackup', { ok: true, data: { operation: 'image', phase: 'cancelled' } });
  await tick();
  out.image = {
    operation: imageRequest?.operation, source: imageRequest?.source,
    cancelled: api.__chamadas().some((call) => call.canal === 'cancelBackup') && el('backupStatusText').textContent === 'Transfer cancelled.',
  };

  el('backupMode').value = 'restore';
  el('backupMode').dispatchEvent(new Event('change'));
  out.restoreFields = visible('backupRestoreFields') && !visible('backupConfirmationRow') && !visible('backupSourceFields');
  api.__setResposta('chooseBackupPath', { ok: true, data: '/fixture/output' });
  el('backupChooseDestination').click();
  await tick();
  el('backupDestinationName').value = 'Recovered files';
  el('backupPassphrase').value = password;
  api.__limparChamadas();
  api.__setResposta('runBackup', { ok: true, data: { operation: 'restore', phase: 'done', destination: '/fixture/output/Recovered files' } });
  el('backupForm').requestSubmit();
  await tick();
  const restoreRequest = api.__chamadas().find((call) => call.canal === 'runBackup')?.args[0];
  out.restored = {
    operation: restoreRequest?.operation, remote: restoreRequest?.remote, parent: restoreRequest?.destinationParent, name: restoreRequest?.destinationName,
    finished: el('backupStatusText').textContent.includes('/fixture/output/Recovered files'),
    noSource: !Object.hasOwn(restoreRequest || {}, 'source'),
  };
  render({ ...base, status: 'desconectado', webdav: null });
  out.signedOut = !visible('telaBackups') && el('backupPassphrase').value === '';
  return out;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, webPreferences: { preload: path.join(__dirname, 'stub-preload.js'), contextIsolation: true, sandbox: true },
  });
  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  assert.deepEqual(await win.webContents.executeJavaScript(`(${probe})()`), {
    screen: true, mismatch: true, invalidSkippedIpc: true,
    uploading: {
      operation: 'files', source: '/fixture/documents', remote: '/documents.t2dbackup', passphraseForwarded: true, cleared: true,
      fieldsLocked: true, cancel: true, progress: true, signedOutLocked: true, bytes: '2.0 KB',
    },
    pending: true, skipped: true, saved: true, imageHint: true,
    image: { operation: 'image', source: '/fixture/system image.img', cancelled: true }, restoreFields: true,
    restored: { operation: 'restore', remote: '/documents.t2dbackup', parent: '/fixture/output', name: 'Recovered files', finished: true, noSource: true },
    signedOut: true,
  });
  console.log('OK: file and image backup, passphrase confirmation, progress, index retry, cancellation and restore screen wiring');
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
