'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

app.disableHardwareAcceleration();

async function probe() {
  const { render } = await import('./app.js');
  const api = window.api;
  const el = (id) => document.getElementById(id);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const signedOut = {
    status: 'desconectado', hasApi: true, variante: 'public',
    stats: { bytes: 0, files: 0, dirs: 0 }, activity: [], log: [],
  };
  const account = (id) => ({ ...signedOut, status: 'conectado', user: { id, name: id } });
  const chats = (title) => ({ ok: true, data: [{ key: title, title, kind: 'grupo', ref: {}, on: false }] });
  const openSync = () => document.querySelector('.nav[data-tela="sync"]').click();
  const chatList = () => el('listaConv').textContent;

  render(account('first'));
  api.__setResposta('conversas', chats('First account only'));
  openSync();
  await settle();
  const firstRendered = chatList().includes('First account only');
  el('apiHash').value = 'fixture-key';
  el('cifraSenha1').value = 'fixture passphrase';
  render(signedOut);
  const cleared = !chatList().includes('First account only') && !el('apiHash').value && !el('cifraSenha1').value;

  render(account('second'));
  api.__setResposta('conversas', chats('Second account only'));
  openSync();
  await settle();
  const secondRefetched = chatList().includes('Second account only') && !chatList().includes('First account only');

  render(signedOut);
  render(account('first'));
  api.__holdResponse('conversas');
  openSync();
  await settle();
  render(signedOut);
  render(account('second'));
  api.__resolveResponse('conversas', chats('Late first-account response'));
  await settle();
  const lateDiscarded = !chatList().includes('Late first-account response');
  openSync();
  await settle();
  const secondStillCurrent = chatList().includes('Second account only');
  return { firstRendered, cleared, secondRefetched, lateDiscarded, secondStillCurrent };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, 'stub-preload.js'), contextIsolation: true, sandbox: true },
  });
  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  assert.deepEqual(await win.webContents.executeJavaScript(`(${probe})()`), {
    firstRendered: true, cleared: true, secondRefetched: true, lateDiscarded: true, secondStillCurrent: true,
  });
  console.log('OK: account switch clears cached chats and credentials and discards a late response from the previous account');
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
