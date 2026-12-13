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
  const expected = { win32: 'T', darwin: '/Users/test/Telegram files', linux: '/home/test/Telegram files' };
  const base = {
    status: 'conectado', hasApi: true, variante: 'public', rclone: true,
    stats: { bytes: 0, files: 0, dirs: 0 }, freeLetters: [], activity: [], log: [],
    webdav: { url: 'http://127.0.0.1:4200/' },
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
  const out = {};
  for (const platform of Object.keys(expected)) {
    const windows = platform === 'win32';
    const mountPath = windows ? null : expected[platform];
    const state = { ...base, platform, mountPath, winfsp: windows, freeLetters: windows ? ['T'] : [] };
    const mounted = { path: windows ? 'T:\\' : mountPath, letter: windows ? 'T' : null, mode: 'rclone' };
    render(state);
    const before = {
      letter: visible('driveLetter'), browse: visible('btPastaMontagem'), mountEnabled: !el('btMontar').disabled,
      mountFolder: el('pastaMontagem').textContent, webdav: visible('webDavCard'),
    };
    if (!windows) {
      api.__setResposta('escolherMontagem', { ok: true, data: `${mountPath} (chosen)` });
      el('btPastaMontagem').click();
      await settle();
      mounted.path = `${mountPath} (chosen)`;
    }
    api.__setResposta('montar', { ok: true, data: { ...state, status: 'montado', mounted } });
    api.__limparChamadas();
    el('btMontar').click();
    await settle();
    el('btAbrir').click();
    await settle();
    out[platform] = {
      before, after: {
        mountTarget: api.__chamadas().find((call) => call.canal === 'montar')?.args[0],
        openCalled: api.__chamadas().some((call) => call.canal === 'abrirUnidade'),
        unmount: visible('btDesmontar'), mount: visible('btMontar'), webdav: visible('webDavCard'),
      },
    };
  }
  render({ ...base, platform: 'linux', mountPath: expected.linux, rclone: false });
  api.__limparChamadas();
  el('btCopiarWebDavUrl').click();
  el('btCopiarWebDavPassword').click();
  await settle();
  out.webdavOnly = {
    mountDisabled: el('btMontar').disabled,
    webdav: visible('webDavCard'), address: el('webDavUrl').textContent,
    copy: api.__chamadas().filter((call) => call.canal === 'copiarWebDav').map((call) => call.args),
  };
  render({ ...base, status: 'desconectado', webdav: null });
  out.hiddenAfterSignOut = !visible('webDavCard') && el('webDavUrl').textContent === '';
  return out;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, webPreferences: { preload: path.join(__dirname, 'stub-preload.js'), contextIsolation: true, sandbox: true },
  });
  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  const out = await win.webContents.executeJavaScript(`(${probe})()`);
  for (const [platform, folder] of Object.entries({ win32: '', darwin: '/Users/test/Telegram files', linux: '/home/test/Telegram files' })) {
    const windows = platform === 'win32';
    assert.deepEqual(out[platform], {
      before: { letter: windows, browse: !windows, mountEnabled: true, mountFolder: folder, webdav: true },
      after: { mountTarget: windows ? 'T' : `${folder} (chosen)`, openCalled: true, unmount: true, mount: false, webdav: true },
    });
    console.log(`OK: ${platform} mount controls, target selection, open drive and WebDAV`);
  }
  assert.deepEqual(out.webdavOnly, {
    mountDisabled: true, webdav: true, address: 'http://127.0.0.1:4200/', copy: [['url'], ['password']],
  });
  assert.equal(out.hiddenAfterSignOut, true);
  console.log('OK: WebDAV connection controls without mount tools, hidden after sign-out');
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
