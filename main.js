'use strict';
const { app, BrowserWindow, clipboard, ipcMain, Tray, Menu, shell, safeStorage, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Engine } = require('./src/engine');
const { validarChave } = require('./src/telegram');
const atualizacao = require('./src/atualizacao');

const PRODUCT = 'Tele2Drive Universal';
const APP_ID = 'io.github.supratimsircar05.tele2driveuniversal';
const WINDOWS = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const VARIANTE = require('./package.json').variant || 'public';

// Keep the fork's profile separate from upstream, including the portable ZIP.
app.setName(PRODUCT);
const userData = process.env.TELE2DRIVE_GUI_PROFILE
  ? path.resolve(process.env.TELE2DRIVE_GUI_PROFILE)
  : path.join(app.getPath('appData'), PRODUCT);
fs.mkdirSync(userData, { recursive: true, mode: 0o700 });
app.setPath('userData', userData);

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const dataDir = path.join(userData, 'dados');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const configFile = path.join(dataDir, 'config.json');
const bundledRclone = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'vendor', WINDOWS ? 'rclone.exe' : 'rclone');
const iconPath = path.join(__dirname, 'assets', 'icon.png');

// Prefer the native credential store. On Linux, Electron's basic_text fallback
// uses a public fixed password, so keep a random key in the private profile instead.
const SECRET_KEYS = ['apiHash', 'session', 'chaveCifra'];
let naoLidos = {};
const arqRegistro = path.join(dataDir, 'registro.log');
function registrar(line) {
  try {
    const st = fs.statSync(arqRegistro);
    if (st.size > 1024 * 1024) fs.renameSync(arqRegistro, arqRegistro + '.1');
  } catch {}
  try { fs.appendFileSync(arqRegistro, line + '\n', { mode: 0o600 }); } catch {}
}

function chaveLocal(create = true) {
  const p = path.join(dataDir, 'chave-local.bin');
  try {
    const k = fs.readFileSync(p);
    if (k.length !== 32) throw new Error('Invalid profile encryption key.');
    return k;
  } catch (e) {
    if (e.code !== 'ENOENT' || !create) throw e;
  }
  const k = crypto.randomBytes(32);
  fs.writeFileSync(p, k, { mode: 0o600, flag: 'wx' });
  return k;
}

function osSecretStore() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (process.platform !== 'linux') return true;
  const backend = safeStorage.getSelectedStorageBackend();
  return backend !== 'basic_text' && backend !== 'unknown';
}

function cifrarSegredo(v) {
  if (osSecretStore()) return safeStorage.encryptString(v).toString('base64');
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', chaveLocal(), iv);
  const d = Buffer.concat([c.update(v, 'utf8'), c.final()]);
  return 'l1:' + Buffer.concat([iv, c.getAuthTag(), d]).toString('base64');
}
function decifrarSegredo(enc) {
  if (enc.startsWith('l1:')) {
    const b = Buffer.from(enc.slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', chaveLocal(false), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
  return safeStorage.decryptString(Buffer.from(enc, 'base64'));
}

function lerArquivoConfig() {
  for (const f of [configFile, configFile + '.bak']) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('Invalid config');
      if (f !== configFile) registrar('Reading the backup configuration.');
      return j;
    } catch (e) { if (e.code !== 'ENOENT') registrar(`${path.basename(f)} could not be read.`); }
  }
  return {};
}

function loadConfig() {
  const raw = lerArquivoConfig();
  const cfg = { ...raw };
  registrar(`--- Starting v${app.getVersion()} (${process.platform}/${process.arch}), credential store: ${osSecretStore() ? 'OS' : 'local profile key'}`);
  naoLidos = {};
  let migrate = false;
  for (const k of SECRET_KEYS) {
    if (raw[k + 'Enc']) {
      try {
        cfg[k] = decifrarSegredo(raw[k + 'Enc']);
        if (osSecretStore() && raw[k + 'Enc'].startsWith('l1:')) migrate = true;
      } catch { cfg[k] = ''; naoLidos[k] = raw[k + 'Enc']; registrar(`Could not unlock saved ${k}. The encrypted value was preserved.`); }
      delete cfg[k + 'Enc'];
    } else if (raw[k]) migrate = true;
  }
  if (migrate) {
    try { saveConfig(cfg); } catch { registrar('Could not migrate saved credentials. Existing configuration was preserved.'); }
  }
  return cfg;
}

function writePrivate(file, text) {
  const tmp = path.join(dataDir, `config-${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

function saveConfig(cfg) {
  const out = { ...cfg };
  for (const k of SECRET_KEYS) {
    if (out[k]) { out[k + 'Enc'] = cifrarSegredo(out[k]); delete naoLidos[k]; }
    else if (naoLidos[k]) out[k + 'Enc'] = naoLidos[k]; // não apaga o que não consegui ler
    delete out[k];
  }
  const txt = JSON.stringify(out, null, 2);
  writePrivate(configFile, txt);
  try { writePrivate(configFile + '.bak', txt); } catch { registrar('Could not update the configuration backup.'); }
}

let win = null;
let tray = null;
let engine = null;
let quitting = false;
let config = {};

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

function stateForRenderer(s = engine.state()) {
  return { ...s, webdav: s.webdav ? { url: s.webdav.url } : null, variante: VARIANTE, versao: app.getVersion() };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1060, height: 740, minWidth: 620, minHeight: 520,
    backgroundColor: '#111a24',
    title: PRODUCT,
    icon: WINDOWS ? path.join(__dirname, 'assets', 'icon.ico') : iconPath,
    autoHideMenuBar: true,
    show: !tray || !process.argv.includes('--oculto'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  const linkHosts = new Set(['my.telegram.org', 'rclone.org', 'winfsp.dev', 'macfuse.github.io', 'github.com']);
  win.webContents.setWindowOpenHandler(({ url }) => {
    const link = new URL(url);
    if (link.protocol === 'https:' && linkHosts.has(link.hostname)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (process.env.TELEDISCO_SHOT && !app.isPackaged) { // dev only: save a screenshot and exit
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      if (process.env.TELEDISCO_SHOT_TAB) {
        await win.webContents.executeJavaScript(
          `(() => { const tab = ${JSON.stringify(process.env.TELEDISCO_SHOT_TAB)}; document.querySelectorAll('.nav').forEach((button) => { if (button.dataset.tela === tab) button.click(); }); })()`
        ).catch(() => {});
        await new Promise((r) => setTimeout(r, 700));
      }
      fs.writeFileSync(process.env.TELEDISCO_SHOT, (await win.webContents.capturePage()).toPNG());
      quitting = true; app.exit(0);
    }, 2500));
  }
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    if (!tray && !MAC) { quitApp(); return; }
    win.hide();
    if (WINDOWS && !config.trayHintShown && tray) {
      tray.displayBalloon({ title: PRODUCT, content: 'The app is still running in the system tray.', iconType: 'info' });
      config.trayHintShown = true; saveConfig(config);
    }
  });
}

function showWindow() { if (win && !win.isDestroyed()) { win.show(); win.focus(); } }

async function openMount() {
  const mount = engine.state().mounted;
  if (!mount || !mount.path) throw new Error('Mount a drive first.');
  const failure = await shell.openPath(mount.path);
  if (failure) throw new Error(failure);
  return true;
}

function reportActionError(e) { if (engine) engine.log('Error:', traduz(e)); }

function updateTray(state) {
  if (!tray) return;
  const m = state && state.mounted;
  tray.setToolTip(m ? `${PRODUCT} · Drive mounted` : PRODUCT);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${PRODUCT}`, click: showWindow },
    m ? { label: 'Open drive', click: () => openMount().catch(reportActionError) }
      : { label: 'Mount drive', enabled: state.status === 'conectado' && state.rclone && (!WINDOWS || state.winfsp), click: () => doMount().catch(reportActionError) },
    ...(m ? [{ label: 'Unmount', click: () => engine.unmount().catch(reportActionError) }] : []),
    { type: 'separator' },
    { label: 'Quit', click: () => quitApp() },
  ]));
}

async function doMount(target) { return engine.state().mounted ? engine.state() : engine.mount(target); }

async function quitApp() {
  const busy = engine && engine.server && [...engine.server.active.values()].some((a) => a.type === 'enviando' || a.type === 'recebendo');
  if (busy) {
    const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Wait', 'Quit anyway'], defaultId: 0, cancelId: 0, title: 'Upload in progress', message: 'Quitting will interrupt files that are still uploading to Telegram.' });
    if (r.response === 0) return;
  }
  quitting = true;
  try { if (engine) await engine.shutdown(); } catch {}
  app.quit();
}

app.whenReady().then(async () => {
  if (WINDOWS) app.setAppUserModelId(APP_ID);
  if (MAC) app.setAboutPanelOptions({ applicationName: PRODUCT, copyright: 'Created by Xerife Tech. English fork by dimzfrantic.' });
  config = loadConfig();
  engine = new Engine({
    dataDir, rclonePath: fs.existsSync(bundledRclone) ? bundledRclone : undefined, config,
    saveConfig: (c) => { config = c; saveConfig(c); },
    log: registrar,
    onState: (s) => { send('estado', stateForRenderer(s)); updateTray(s); },
  });
  engine.onLoggedIn = () => {
    if (config.autoMount) doMount().then(() => engine.refreshLetters()).catch(reportActionError);
  };
  try {
    tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: MAC ? 18 : 24 }));
    tray.on('click', showWindow);
  } catch { registrar('System tray unavailable.'); }
  createWindow();
  updateTray(engine.state());
  if (WINDOWS) engine.refreshLetters().catch(reportActionError);

  try {
    await engine.resume();
  } catch (e) { engine.log('Did not reconnect:', e.message); }
}).catch((error) => {
  dialog.showErrorBox(`${PRODUCT} could not start`, error.message);
  app.exit(1);
});

app.on('second-instance', showWindow);
app.on('activate', showWindow);
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quitApp(); } });

// ---------- IPC (só invoke; o renderer não tem Node) ----------
const wrap = (fn) => async (_e, ...args) => {
  try { return { ok: true, data: await fn(...args) }; }
  catch (e) { const m = traduz(e); if (engine) engine.log('Error:', m); return { ok: false, error: m }; }
};
function traduz(e) {
  const m = String(e.errorMessage || e.message || e);
  const map = {
    PHONE_NUMBER_INVALID: 'Invalid phone number. Include the country code, e.g. +1 555 000 0000',
    PHONE_CODE_INVALID: 'Wrong code.',
    PHONE_CODE_EXPIRED: 'The code expired. Request another one.',
    PASSWORD_HASH_INVALID: 'Wrong two-step verification password.',
    API_ID_INVALID: 'This Telegram app key is not valid. Check the api_id and api_hash in Options.',
    FLOOD_WAIT: 'Too many attempts. Wait a few minutes.',
    PHONE_NUMBER_BANNED: 'This number is banned by Telegram.',
  };
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k];
  return m;
}

ipcMain.handle('estado', wrap(() => stateForRenderer()));
ipcMain.handle('enviarCodigo', wrap((phone) => engine.sendCode(phone)));
ipcMain.handle('entrar', wrap((code) => engine.signIn(code)));
ipcMain.handle('senha', wrap((pw) => engine.checkPassword(pw)));
ipcMain.handle('qrIniciar', wrap(() => { engine.startQr().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('qrCancelar', wrap(() => engine.cancelQr()));
ipcMain.handle('pararReconexao', wrap(() => engine.pararReconexao()));
ipcMain.handle('limparPrevias', wrap(() => engine.limparPrevias()));
ipcMain.handle('montar', wrap(async (target) => stateForRenderer(await doMount(target))));
ipcMain.handle('desmontar', wrap(() => engine.unmount()));
ipcMain.handle('abrirUnidade', wrap(openMount));
ipcMain.handle('escolherMontagem', wrap(async () => {
  if (WINDOWS) throw new Error('Choose a drive letter.');
  const result = await dialog.showOpenDialog(win, { title: 'Choose an empty mount folder', properties: ['openDirectory', 'createDirectory'], defaultPath: engine.state().mountPath });
  return result.canceled ? null : result.filePaths[0];
}));
ipcMain.handle('copiarWebDav', wrap(async (field) => {
  if (field !== 'url' && field !== 'password') throw new Error('Unknown connection field.');
  const connection = await engine.webdavConnection();
  if (!connection) throw new Error('Sign in to start WebDAV.');
  clipboard.writeText(connection[field]);
  return true;
}));
ipcMain.handle('letras', wrap(() => engine.refreshLetters()));
ipcMain.handle('backup', wrap(() => engine.backupNow()));
ipcMain.handle('conversas', wrap(() => engine.listarConversas()));
ipcMain.handle('salvarSync', wrap((o) => engine.salvarSync(o)));
ipcMain.handle('sincronizar', wrap(() => { engine.sincronizar().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('buscarMudancas', wrap(() => engine.buscarMudancas()));
ipcMain.handle('reativarPasta', wrap((k) => engine.reativarPasta(k)));
ipcMain.handle('esquecerPasta', wrap((k) => engine.esquecerPasta(k)));
ipcMain.handle('sair', wrap(async () => {
  await engine.logout();
  delete naoLidos.session;
  delete naoLidos.chaveCifra;
  saveConfig(config);
}));
ipcMain.handle('abrirDados', wrap(() => shell.openPath(dataDir)));
ipcMain.handle('validarChaveApi', wrap((id, hash) => validarChave(id, hash)));
ipcMain.handle('salvarChaveApi', wrap((id, hash) => engine.setApiKey(id, hash)));
ipcMain.handle('limparChaveApi', wrap(async () => {
  const result = await engine.clearApiKey();
  delete naoLidos.apiHash;
  saveConfig(config);
  return result;
}));
const LOGIN_ITEM = WINDOWS ? { path: process.execPath, args: ['--oculto'] } : {};
const CAN_AUTOSTART = app.isPackaged && (WINDOWS || MAC);
ipcMain.handle('opcoes', wrap(() => ({
  autoMount: !!config.autoMount,
  autoStart: CAN_AUTOSTART && app.getLoginItemSettings(LOGIN_ITEM).openAtLogin,
  autoStartAvailable: CAN_AUTOSTART,
  cacheSizeGB: config.cacheSizeGB || 10,
  miniaturas: config.miniaturas !== false,
  modoEnvio: config.modoEnvio === 'cache' ? 'cache' : 'direto',
  cachePreviasMB: engine._limitePrevias(),
  pastaCache: engine._pastaCache(),
  pastaCachePadrao: !config.pastaCache,
})));
ipcMain.handle('salvarOpcoes', wrap(async (o) => {
  const before = engine.state();
  if ('autoMount' in o) config.autoMount = !!o.autoMount;
  if ('cacheSizeGB' in o) engine.setCacheSize(o.cacheSizeGB);
  if (WINDOWS && 'miniaturas' in o) engine.setMiniaturas(o.miniaturas);
  if (CAN_AUTOSTART && 'autoStart' in o) app.setLoginItemSettings({ openAtLogin: !!o.autoStart, ...LOGIN_ITEM });
  saveConfig(config);
  const remontar = engine.setOpcoesCache({ modoEnvio: o.modoEnvio, cachePreviasMB: o.cachePreviasMB, pastaCache: o.pastaCache });
  const alterouLimite = before.modoEnvio === 'cache' && before.cacheSizeGB !== engine.state().cacheSizeGB;
  if (before.mounted && (remontar || alterouLimite)) {
    // In cache mode rclone can have queued writes that have not reached WebDAV yet.
    if (before.modoEnvio === 'cache' || engine.server?.active.size) return { remontar: 'depois' };
    await engine.unmount();
    await doMount(before.mounted.letter || before.mounted.path);
    return { remontar: 'feito' };
  }
  return true;
}));
ipcMain.handle('escolherPastaCache', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose a cache location', properties: ['openDirectory', 'createDirectory'], defaultPath: engine._pastaCache() });
  if (r.canceled || !r.filePaths[0]) return null;
  const selected = await fs.promises.realpath(r.filePaths[0]);
  const mount = engine.state().mounted;
  if (mount?.path) {
    const relative = path.relative(mount.path, selected);
    if (!relative || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))) {
      throw new Error('Choose a cache location outside the mounted drive.');
    }
  }
  return path.join(selected, 'Tele2Drive-Universal-cache');
}));
ipcMain.handle('cifraLigar', wrap((senha) => engine.ligarCifra(senha)));
ipcMain.handle('cifraDesligar', wrap(() => engine.desligarCifra()));
ipcMain.handle('cifraDesbloquear', wrap((senha) => engine.desbloquearCifra(senha)));
ipcMain.handle('cifraTrocar', wrap((atual, nova) => engine.trocarSenhaCifra(atual, nova)));

// --- update check (logic lives in src/atualizacao.js) ----------------------------------------
// Ask GitHub at most once an hour; a failed background attempt still counts as an attempt so
// a machine that is offline or rate limited does not hammer the API.
ipcMain.handle('verificarAtualizacao', wrap(async (forcar) => {
  const atual = app.getVersion();
  if (!app.isPackaged && process.env.TELE2DRIVE_SKIP_UPDATE_CHECK === '1') return { disponivel: false, atual };
  if (forcar || atualizacao.precisaChecar(config.atualizacao)) {
    try {
      const r = await atualizacao.buscarRelease();
      config.atualizacao = { checadoEm: Date.now(), tag: r?.tag || null };
    } catch (e) {
      registrar(`update check failed: ${e.message}`);
      config.atualizacao = { ...(config.atualizacao || {}), checadoEm: Date.now() };
      saveConfig(config);
      if (forcar) throw e;
    }
    saveConfig(config);
  }
  const nova = atualizacao.avaliar({
    atual,
    cache: config.atualizacao,
    ignorada: forcar ? null : config.atualizacaoIgnorada,
  });
  return nova ? { disponivel: true, atual, ...nova } : { disponivel: false, atual, semRelease: config.atualizacao?.tag === null };
}));

ipcMain.handle('ignorarAtualizacao', wrap(async (versao) => {
  if (!atualizacao.parseVersao(versao)) throw new Error('Unknown version.');
  config.atualizacaoIgnorada = String(versao);
  saveConfig(config);
  return true;
}));

ipcMain.handle('abrirAtualizacao', wrap(async () => {
  const release = atualizacao.avaliar({ atual: app.getVersion(), cache: config.atualizacao });
  const url = release?.url || '';
  // never open anything but this project's own release pages
  if (!url.startsWith(`https://github.com/${atualizacao.REPO}/releases/`)) throw new Error('No release page to open yet.');
  await shell.openExternal(url);
  return true;
}));
