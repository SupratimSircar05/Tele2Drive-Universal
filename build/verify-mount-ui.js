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
  const rclone = { source: 'installer', path: '/fixture/deps/rclone/rclone' };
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
    const driver = { name: { win32: 'WinFsp', darwin: 'macFUSE', linux: 'FUSE' }[platform], status: 'ready' };
    const mountSetup = { ready: true, rclone, driver };
    const state = { ...base, platform, mountPath, winfsp: windows, freeLetters: windows ? ['T'] : [], mountSetup };
    const mounted = { path: windows ? 'T:\\' : mountPath, letter: windows ? 'T' : null, mode: 'rclone' };
    render(state);
    const before = {
      letter: visible('driveLetter'), browse: visible('btPastaMontagem'), mountEnabled: !el('btMontar').disabled,
      mountFolder: el('pastaMontagem').textContent, webdav: visible('webDavCard'), setupHidden: !visible('mountDependencies'),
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
  const linux = { ...base, platform: 'linux', mountPath: expected.linux };
  render({ ...linux, mountSetup: { ready: false, rclone: { source: 'missing', path: null }, driver: { name: 'FUSE', status: 'missing-helper' } } });
  api.__limparChamadas();
  el('btCopiarWebDavUrl').click();
  el('btCopiarWebDavPassword').click();
  await settle();
  out.webdavOnly = {
    mountDisabled: el('btMontar').disabled,
    webdav: visible('webDavCard'), address: el('webDavUrl').textContent,
    copy: api.__chamadas().filter((call) => call.canal === 'copiarWebDav').map((call) => call.args),
  };
  api.__setResposta('refreshMountSetup', { ok: true, data: { ...linux, mountSetup: { ready: true, rclone, driver: { name: 'FUSE', status: 'ready' } } } });
  out.repair = {
    open: el('mountDependencies').open, installerCopyVisible: visible('btCopyMountSetup'), missingText: el('mountSetupMessage').textContent.includes('rclone is missing'),
  };
  el('btCopyMountSetup').click();
  el('btRefreshMountSetup').click();
  await settle();
  out.repair.copied = api.__chamadas().some((call) => call.canal === 'copyMountSetupCommand');
  out.repair.rechecked = api.__chamadas().some((call) => call.canal === 'refreshMountSetup') && !el('btMontar').disabled && !visible('mountDependencies');
  render({ ...linux, mountSetup: { ready: false, rclone, driver: { name: 'FUSE', status: 'access-denied' } } });
  out.deviceDenied = el('btMontar').disabled && /\/dev\/fuse/.test(el('mountSetupMessage').textContent);
  const mac = { ...base, platform: 'darwin', mountPath: expected.darwin };
  const approval = { ready: true, rclone, driver: { name: 'macFUSE', status: 'approval-unverified', backend: 'fskit' } };
  render({ ...mac, mountSetup: { ...approval, ready: false, rclone: { path: null, source: 'missing' } } });
  out.macMissingTool = el('discoSub').textContent === 'Mount setup incomplete' && el('mountSetupMessage').textContent === 'rclone is missing.';
  render({ ...mac, mountSetup: approval });
  out.macApproval = {
    collapsed: !el('mountDependencies').open, mountAllowed: !el('btMontar').disabled,
    guidance: el('mountSetupMessage').textContent.includes('Login Items & Extensions'),
    unverified: el('discoSub').textContent === 'macFUSE approval unverified',
  };
  const error = 'mount stopped before calling Init: %!w(<nil>)';
  const initFailure = { ...approval, error, errorKind: 'fskit-init' };
  render({ ...mac, mountSetup: initFailure });
  api.__limparChamadas();
  el('btOpenMountSettings').click();
  await settle();
  out.macFailure = {
    expanded: el('mountDependencies').open, retryAllowed: !el('btMontar').disabled, webdav: visible('webDavCard'),
    nativeSettings: visible('btOpenMountSettings') && api.__chamadas().some((call) => call.canal === 'openMountSettings'),
    exactSteps: /Extensions → By Category.+info button beside File System Extensions.+FSKit Modules.+macFUSE and macFUSE \(local\).+Done/.test(el('mountSetupMessage').textContent),
    genericDoesNotAssertApproval: !el('mountSetupMessage').textContent.includes('reported that a macFUSE extension is off'),
    reinstallHidden: !visible('btCopyMountSetup'), originalError: el('mountSetupError').textContent === error,
  };
  const specific = { ...approval, error: 'macFUSE extension io.macfuse.app.fsmodule.macfuse is not enabled', errorKind: 'fskit-approval' };
  render({ ...mac, mountSetup: specific });
  out.macExplicitApproval = !el('btMontar').disabled && el('mountSetupMessage').textContent.includes('reported that a macFUSE extension is off') && el('mountSetupError').textContent === specific.error;
  const approved = { ready: true, rclone, driver: { ...approval.driver, status: 'ready' } };
  api.__setResposta('refreshMountSetup', { ok: true, data: { ...mac, mountSetup: { ...approved, error } } });
  el('btRefreshMountSetup').click();
  await settle();
  out.macEnabled = !el('btMontar').disabled && el('mountSetupError').textContent === error && !visible('btCopyMountSetup');
  render({ ...mac, mountSetup: approved });
  out.macClean = !visible('mountDependencies') && !el('btMontar').disabled;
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
      before: { letter: windows, browse: !windows, mountEnabled: true, mountFolder: folder, webdav: true, setupHidden: true },
      after: { mountTarget: windows ? 'T' : `${folder} (chosen)`, openCalled: true, unmount: true, mount: false, webdav: true },
    });
    console.log(`OK: ${platform} mount controls, target selection, open drive and WebDAV`);
  }
  assert.deepEqual(out.webdavOnly, {
    mountDisabled: true, webdav: true, address: 'http://127.0.0.1:4200/', copy: [['url'], ['password']],
  });
  assert.deepEqual(out.repair, { open: true, installerCopyVisible: true, missingText: true, copied: true, rechecked: true });
  assert.equal(out.deviceDenied, true);
  assert.equal(out.macMissingTool, true);
  assert.deepEqual(out.macApproval, { collapsed: true, mountAllowed: true, guidance: true, unverified: true });
  assert.deepEqual(out.macFailure, { expanded: true, retryAllowed: true, webdav: true, nativeSettings: true, exactSteps: true, genericDoesNotAssertApproval: true, reinstallHidden: true, originalError: true });
  assert.equal(out.macExplicitApproval, true);
  assert.equal(out.macEnabled, true);
  assert.equal(out.macClean, true);
  assert.equal(out.hiddenAfterSignOut, true);
  console.log('OK: WebDAV without mount tools, installer recovery, Linux device access, and macOS approval status');
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
