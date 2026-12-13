// Desktop renderer. The preload bridge exposes only the IPC it needs.
import { setupBackups } from './backups.js';

const $ = (id) => document.getElementById(id);
const api = window.api;
let estado = null;
let telaAtual = 'unidade';
let aba = 'qr';
let qrPedido = false;
let editandoChave = false;   // public build: user asked to change the key from the login screen
let mountFolderDraft;
let mounting = false;
let conversas = null;
let chatRequest = null;

const fmt = (b) => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), u.length - 1);
  return (b / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + u[i];
};
const backups = setupBackups(api, fmt, updateBackupLocks);

function updateBackupLocks() {
  const busy = backups.running();
  $('btDesmontar').disabled = busy;
  $('btSair').disabled = busy;
  if (estado) {
    const windows = estado.platform === 'win32';
    const tools = estado.mountSetup?.ready;
    const hasTarget = windows ? $('letra').value : (mountFolderDraft || estado.mountPath);
    $('btMontar').disabled = busy || mounting || !tools || !hasTarget;
  }
}

function toast(msg, erro) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast' + (erro ? ' erro' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('oculto'), erro ? 7000 : 3500);
}

async function chamar(botao, fn, ...args) {
  if (botao) botao.disabled = true;
  const erroEl = botao && botao.closest('.cartao') ? botao.closest('.cartao').querySelector('.erro-inline') : null;
  if (erroEl) erroEl.classList.add('oculto');
  try {
    const r = await api[fn](...args);
    if (!r.ok) { toast(r.error, true); if (erroEl) { erroEl.textContent = r.error; erroEl.classList.remove('oculto'); } return null; }
    return r.data === undefined ? true : r.data;
  } finally { if (botao) botao.disabled = false; }
}

function mostrar(id) {
  for (const s of document.querySelectorAll('.tela')) s.classList.toggle('oculto', s.id !== id);
}

function renderMountSetup(s) {
  const card = $('mountDependencies');
  const setup = s.mountSetup;
  const approvalUnverified = setup?.driver.status === 'approval-unverified';
  const hidden = !setup || !!s.mounted || (setup.ready && !approvalUnverified && !setup.error);
  card.classList.toggle('oculto', hidden);
  if (hidden) { delete card.dataset.status; return; }

  const override = setup.rclone.source === 'override' && !setup.rclone.path;
  const fskit = setup.driver.backend === 'fskit';
  const missingDriver = setup.driver.status === 'missing';
  const blockedDevice = ['missing-device', 'access-denied'].includes(setup.driver.status);
  const fskitSteps = 'Open System Settings → General → Login Items & Extensions → Extensions → By Category. Click the info button beside File System Extensions (FSKit Modules on some macOS versions). Turn on macFUSE and macFUSE (local), then click Done. The pane may be called Login Items.';
  let message;
  if (override) message = 'TELE2DRIVE_RCLONE does not point to an executable. Correct or remove that override, then reopen the app.';
  else if (!setup.rclone.path) message = missingDriver ? `rclone and ${setup.driver.name} are missing.` : 'rclone is missing.';
  else if (missingDriver) message = `${setup.driver.name} is missing. Respond to any operating system prompts when the installer sets it up.`;
  else if (setup.driver.status === 'missing-helper') message = 'Linux could not find the FUSE mount helper. Run the installer to check FUSE setup.';
  else if (blockedDevice) message = 'The app cannot use /dev/fuse. Check that the host exposes the device and allows your user to open it.';
  else if (setup.errorKind === 'fskit-approval') message = `macOS reported that a macFUSE extension is off. ${fskitSteps}`;
  else if (setup.errorKind === 'fskit-init') message = `The mount stopped before opening the drive. ${fskitSteps}`;
  else if (approvalUnverified && fskit) message = `If mounting fails, check the macFUSE setting. ${fskitSteps}`;
  else if (approvalUnverified) message = 'macFUSE is installed. If macOS blocks the mount, check System Settings → Privacy & Security for a macFUSE approval prompt and follow the on-screen instructions.';
  else if (!setup.ready) message = 'Native mounting is unavailable on this platform.';
  else if (fskit) message = 'macFUSE (local) is enabled. Review the last error below and try mounting again.';
  else message = 'The last mount could not start. Check setup or run the installer to repair the mount tools.';

  const canRepair = !override && setup.driver.status !== 'unsupported' && (!setup.rclone.path || (!fskit && (!setup.ready || !!setup.error)));
  const showSettings = fskit && (approvalUnverified || !!setup.error);
  const status = `${setup.driver.status}/${setup.rclone.source}/${!!setup.error}`;
  if (card.dataset.status !== status) card.open = !setup.ready || !!setup.error;
  card.dataset.status = status;
  $('mountSetupTitle').textContent = setup.error ? 'Mount recovery' : setup.ready && approvalUnverified ? 'macFUSE approval' : 'Mount setup';
  $('mountSetupMessage').textContent = message;
  $('mountSetupError').textContent = setup.error || '';
  $('mountSetupError').classList.toggle('oculto', !setup.error);
  $('btOpenMountSettings').classList.toggle('oculto', !showSettings);
  $('btCopyMountSetup').classList.toggle('oculto', !canRepair);
  $('mountSetupInstallerHint').classList.toggle('oculto', !canRepair);
}

function signedIn(s) { return s?.status === 'conectado' || s?.status === 'montado'; }

function clearPreviousAccount() {
  conversas = null;
  chatRequest = null;
  $('filtroConv').value = '';
  $('listaConv').innerHTML = '<p class="vazio">Open this tab while signed in to load your chats.</p>';
  desenharPastas([]);
  agendaMexida = false;
  $('apiHash').value = '';
  $('apiHashLogin').value = '';
  $('cod').value = '';
  $('senha').value = '';
  limpaSenhas();
}

function render(s) {
  const logado = signedIn(s);
  const accountChanged = signedIn(estado) && (!logado || estado.user?.id !== s.user?.id);
  if (accountChanged) clearPreviousAccount();
  estado = s;
  backups.setSession(logado, s.backupState);
  if (s.versao) $('versaoApp').textContent = 'v' + s.versao;
  // The header carries navigation only after sign-in. Before that the window has a single job —
  // take the app key (public build) or show the QR code — so Options and Log stay out of the way.
  document.querySelector('nav').classList.toggle('oculto', !logado);
  document.querySelectorAll('.nav').forEach((b) => b.classList.remove('oculto'));
  $('usuario').innerHTML = s.user ? `Signed in as<br><b></b>` : '';
  if (s.user) $('usuario').querySelector('b').textContent = s.user.name || s.user.phone;

  const semChave = !s.hasApi;
  const publico = s.variante === 'public';
  // The key form owns the screen when there is no key yet (first run of the public build) or when
  // the user asked to change it from the login screen.
  const formChave = semChave || editandoChave;
  $('semChave').classList.toggle('oculto', !semChave);
  $('telaLogin').classList.toggle('modo-chave', semChave);
  if (!logado) {
    telaAtual = 'unidade';   // nav is hidden while signed out: never leave a dead screen open
    mostrar('telaLogin');
    $('passoChave').classList.toggle('oculto', !formChave);
    $('btCancelarChave').classList.toggle('oculto', !editandoChave);
    $('linhaTrocarChave').classList.toggle('oculto', !(publico && !formChave));
    const reconectando = s.status === 'reconectando';
    $('passoReconectando').classList.toggle('oculto', !reconectando);
    $('dicaReconectando').textContent = s.semRede ? 'No internet, or Telegram did not answer. Retrying on its own... (your login is still saved)' : 'Using your saved login. No need to scan again.';
    const inicio = s.status === 'desconectado' || s.status === 'aguardando-qr';
    $('abas').classList.toggle('oculto', !inicio || formChave);
    $('passoQr').classList.toggle('oculto', formChave || !(inicio && aba === 'qr'));
    $('passoTel').classList.toggle('oculto', formChave || !(inicio && aba === 'tel'));
    $('passoCod').classList.toggle('oculto', s.status !== 'aguardando-codigo');
    $('passoSenha').classList.toggle('oculto', s.status !== 'aguardando-senha');
    document.querySelectorAll('.aba').forEach((x) => x.classList.toggle('ativo', x.dataset.aba === aba));
    if (s.qr) { $('qrImg').src = s.qr.dataUrl; $('qrCarregando').classList.add('oculto'); }
    else { $('qrImg').removeAttribute('src'); $('qrCarregando').classList.remove('oculto'); }
    // QR Code starts by itself, no clicking needed
    if (s.hasApi && !formChave && aba === 'qr' && s.status === 'desconectado' && !qrPedido) { qrPedido = true; api.qrIniciar(); }
    if (s.status === 'aguardando-qr') qrPedido = true;
  } else {
    qrPedido = false;
    $('qrImg').removeAttribute('src');
    $('cod').value = '';
    $('senha').value = '';
    mostrar({ unidade: 'telaUnidade', backups: 'telaBackups', sync: 'telaSync', opcoes: 'telaOpcoes', registro: 'telaRegistro' }[telaAtual]);
    renderSync(s.sync);
    if (accountChanged && telaAtual === 'sync') carregarConversas();
  }

  const windows = s.platform === 'win32';
  const m = s.mounted;
  if (!logado) mountFolderDraft = undefined;
  const hasMountTools = s.mountSetup?.ready;
  const setupLabel = hasMountTools && s.mountSetup.driver.status === 'approval-unverified' ? 'macFUSE approval unverified' : '';
  const mountFolder = m?.path || mountFolderDraft || s.mountPath;
  $('disco').classList.toggle('montado', !!m);
  $('discoTitulo').textContent = m?.letter ? `Drive ${m.letter}:` : 'Drive';
  $('discoSub').textContent = m ? 'Mounted' : mounting ? 'Mounting…' : setupLabel || (hasMountTools ? 'Ready to mount' : 'Mount setup incomplete');
  $('pastaMontagem').textContent = mountFolder || '';
  $('pastaMontagem').classList.toggle('oculto', windows || !mountFolder);
  $('driveLetter').classList.toggle('oculto', !windows);
  $('btPastaMontagem').classList.toggle('oculto', windows || !!m);
  $('btPastaMontagem').disabled = mounting;
  $('dicaMontagem').textContent = windows ? '' : 'Choose an empty local folder. The drive appears there while mounted.';
  $('dicaMontagem').classList.toggle('oculto', windows || !!m);
  $('btMontar').classList.toggle('oculto', !!m);
  $('btAbrir').classList.toggle('oculto', !m);
  $('btDesmontar').classList.toggle('oculto', !m);
  $('letra').disabled = !!m || mounting;
  const sel = $('letra');
  const letras = [...new Set([m?.letter, ...(s.freeLetters || [])].filter((letter) => /^[A-Z]$/.test(letter)))].sort();
  const atual = m ? m.letter : (sel.value || s.letter);
  if (sel.dataset.l !== letras.join()) {
    sel.replaceChildren(...letras.map((letter) => new Option(`${letter}:`, letter)));
    sel.dataset.l = letras.join();
  }
  sel.value = letras.includes(atual) ? atual : (letras.includes(s.letter) ? s.letter : letras[letras.length - 1] || '');
  updateBackupLocks();
  $('nArq').textContent = s.stats.files.toLocaleString('en-US');
  $('nPastas').textContent = s.stats.dirs.toLocaleString('en-US');
  $('nUso').textContent = fmt(s.stats.bytes);
  renderMountSetup(s);
  $('webDavCard').classList.toggle('oculto', !s.webdav);
  $('webDavUrl').textContent = s.webdav?.url || '';
  $('opcoesMiniaturas').classList.toggle('oculto', !windows);
  if (s.channel) $('nomeCanal').textContent = s.channel.title;
  const mi = s.miniaturas;
  $('infoMiniaturas').textContent = !mi || !mi.ligado ? 'Off.' : !s.mounted ? 'Starts when the drive is mounted.'
    : mi.total ? `${mi.feitos.toLocaleString('en-US')} of ${mi.total.toLocaleString('en-US')} ready${mi.rodando ? ' — preparing...' : mi.feitos >= mi.total ? ' ✓' : ''}` : (mi.ativo ? 'Starting...' : '');
  $('infoPrevias').textContent = s.previas ? `In use: ${fmt(s.previas.bytes)} of ${fmt(s.previas.limite)} (${s.previas.arquivos.toLocaleString('en-US')} previews)` : (s.cachePreviasMB === 0 ? 'Off: nothing is stored on disk.' : '');
  if (pastaCacheEscolhida === undefined) $('infoPastaCache').textContent = s.pastaCache || '';
  renderCifra(s.cifra);
  renderChave(s.apiKey);

  const at = $('atividade');
  if (!s.activity.length) at.innerHTML = '<p class="vazio">No transfers right now.</p>';
  else {
    at.innerHTML = '';
    for (const a of s.activity) {
      const el = document.createElement('div');
      el.className = 'item';
      el.innerHTML = '<span class="tipo"></span><span class="nome"></span><span></span><progress></progress>';
      el.children[0].textContent = { enviando: 'Uploading', recebendo: 'Receiving', baixando: 'Downloading' }[a.type] || a.type;
      el.children[1].textContent = a.name;
      el.children[2].textContent = a.total ? `${fmt(a.done)} / ${fmt(a.total)}` : fmt(a.done);
      const progress = el.querySelector('progress');
      progress.setAttribute('aria-label', `${el.children[0].textContent} ${a.name}`);
      if (a.total) { progress.max = a.total; progress.value = Math.min(a.done, a.total); }
      at.appendChild(el);
    }
  }
  const log = $('log');
  const fim = log.scrollTop + log.clientHeight >= log.scrollHeight - 10;
  log.textContent = s.log.join('\n');
  if (fim) log.scrollTop = log.scrollHeight;
}

// ---------- events ----------
document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', async () => {
  document.querySelectorAll('.nav').forEach((x) => x.classList.toggle('ativo', x === b));
  if (telaAtual === 'opcoes' && b.dataset.tela !== 'opcoes') {
    $('apiHash').value = '';
    limpaSenhas();
  }
  telaAtual = b.dataset.tela;
  if (telaAtual === 'opcoes') carregarOpcoes();
  if (telaAtual === 'sync' && !conversas) carregarConversas();
  if (estado) render(estado);
}));

function normalizaTelefone(p) {
  let s = String(p || '').trim();
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2); // 00xx -> +xx
  if (d.length < 8) return null;
  return '+' + d;
}

const previa = () => { const v = $('tel').value.trim(); const n = normalizaTelefone(v); $('telPrevia').textContent = v ? (n ? 'The code will be sent to: ' + n : 'Incomplete number: include the country code, e.g. +1 555 000 0000.') : ''; };
$('tel').addEventListener('input', previa);
document.querySelectorAll('.aba').forEach((b) => b.addEventListener('click', () => {
  aba = b.dataset.aba;
  document.querySelectorAll('.aba').forEach((x) => x.classList.toggle('ativo', x === b));
  if (aba === 'tel') { api.qrCancelar(); setTimeout(() => $('tel').focus(), 50); }
  else qrPedido = false; // generates the QR again
  if (estado) render(estado);
}));
api.aoErro((m) => { toast(m, true); qrPedido = aba === 'qr'; setTimeout(() => { qrPedido = false; if (estado) render(estado); }, 5000); });
$('btCodigo').onclick = async () => {
  const r = await chamar($('btCodigo'), 'enviarCodigo', $('tel').value);
  if (r) { $('dicaCod').textContent = r.viaApp ? 'The code arrived in the Telegram app (chat "Telegram").' : 'The code was sent by SMS.'; setTimeout(() => $('cod').focus(), 50); }
};
$('btVoltarTel').onclick = () => { aba = 'tel'; render({ ...estado, status: 'desconectado' }); };
$('btEntrar').onclick = async () => {
  const r = await chamar($('btEntrar'), 'entrar', $('cod').value);
  if (r && !r.needPassword) toast('Signed in to Telegram.');
  if (r && r.needPassword) setTimeout(() => $('senha').focus(), 50);
};
$('btSenha').onclick = async () => {
  const password = $('senha').value;
  $('senha').value = '';
  const r = await chamar($('btSenha'), 'senha', password);
  if (r) toast('Signed in to Telegram.');
};
for (const [inp, bt] of [['tel', 'btCodigo'], ['cod', 'btEntrar'], ['senha', 'btSenha']]) {
  $(inp).addEventListener('keydown', (e) => { if (e.key === 'Enter') $(bt).click(); });
}

$('btMontar').onclick = async () => {
  if (mounting) return;
  const target = estado.platform === 'win32' ? $('letra').value : (mountFolderDraft || estado.mountPath);
  mounting = true;
  render(estado);
  try {
    const mounted = await chamar($('btMontar'), 'montar', target);
    if (mounted) { mountFolderDraft = undefined; render(mounted); toast('Drive mounted.'); }
  } finally { mounting = false; render(estado); }
};
$('btPastaMontagem').onclick = async () => {
  const folder = await chamar($('btPastaMontagem'), 'escolherMontagem');
  if (folder) { mountFolderDraft = folder; render(estado); }
};
$('btCopiarWebDavUrl').onclick = async () => {
  if (await chamar($('btCopiarWebDavUrl'), 'copiarWebDav', 'url')) toast('WebDAV address copied.');
};
$('btCopiarWebDavPassword').onclick = async () => {
  if (await chamar($('btCopiarWebDavPassword'), 'copiarWebDav', 'password')) toast('WebDAV password copied.');
};
$('btCopyMountSetup').onclick = async () => {
  if (await chamar($('btCopyMountSetup'), 'copyMountSetupCommand')) toast('Installer command copied.');
};
$('btOpenMountSettings').onclick = () => chamar($('btOpenMountSettings'), 'openMountSettings');
$('btRefreshMountSetup').onclick = async () => {
  const state = await chamar($('btRefreshMountSetup'), 'refreshMountSetup');
  if (!state) return;
  render(state);
  const approvalMessage = state.mountSetup.ready && state.mountSetup.driver.status === 'approval-unverified' ? 'Mount approval is still unverified.' : '';
  toast(approvalMessage || (state.mountSetup.ready ? 'Mount tools are available.' : 'Mount setup still needs attention.'));
};
$('btAbrir').onclick = () => chamar($('btAbrir'), 'abrirUnidade');
$('btOutraConta').onclick = () => { qrPedido = false; api.pararReconexao(); };
$('btDesmontar').onclick = () => chamar($('btDesmontar'), 'desmontar');
$('letra').addEventListener('focus', () => api.letras());

let pastaCacheEscolhida; // undefined = unchanged; '' = default
const modoEscolhido = () => (document.querySelector('input[name=modoEnvio]:checked') || {}).value || 'direto';
const atualizaModo = () => $('lblCache').classList.toggle('oculto', modoEscolhido() !== 'cache');
document.querySelectorAll('input[name=modoEnvio]').forEach((r) => r.addEventListener('change', atualizaModo));
async function carregarOpcoes() {
  const o = await chamar(null, 'opcoes');
  if (!o) return;
  $('optAutoMount').checked = o.autoMount;
  $('optAutoStart').checked = o.autoStart;
  $('optAutoStartRow').classList.toggle('oculto', !o.autoStartAvailable);
  $('optCache').value = o.cacheSizeGB;
  $('optMiniaturas').checked = o.miniaturas;
  document.querySelectorAll('input[name=modoEnvio]').forEach((r) => { r.checked = r.value === o.modoEnvio; });
  const sel = $('optPrevias');
  if (![...sel.options].some((x) => Number(x.value) === o.cachePreviasMB)) sel.add(new Option(`${o.cachePreviasMB} MB`, String(o.cachePreviasMB)));
  sel.value = String(o.cachePreviasMB);
  pastaCacheEscolhida = undefined;
  $('infoPastaCache').textContent = o.pastaCache;
  atualizaModo();
}
$('btPastaCache').onclick = async () => {
  const p = await chamar($('btPastaCache'), 'escolherPastaCache');
  if (p) { pastaCacheEscolhida = p; $('infoPastaCache').textContent = p + '  (click Save)'; }
};
$('btPastaPadrao').onclick = () => { pastaCacheEscolhida = ''; $('infoPastaCache').textContent = 'Default folder (click Save)'; };
$('btSalvarOpc').onclick = async () => {
  const o = { autoMount: $('optAutoMount').checked, autoStart: $('optAutoStart').checked, cacheSizeGB: Number($('optCache').value), miniaturas: $('optMiniaturas').checked, modoEnvio: modoEscolhido(), cachePreviasMB: Number($('optPrevias').value) };
  if (pastaCacheEscolhida !== undefined) o.pastaCache = pastaCacheEscolhida;
  const r = await chamar($('btSalvarOpc'), 'salvarOpcoes', o);
  if (!r) return;
  pastaCacheEscolhida = undefined;
  toast(r.remontar === 'feito' ? 'Options saved. The drive was remounted.' : r.remontar === 'depois' ? 'Options saved. Wait for uploads to finish before remounting to apply the new options.' : 'Options saved.');
  carregarOpcoes();
};

// ---------- Telegram app key (api_id / api_hash) ----------
function renderChave(k) {
  if (!k) return;
  $('chaveStatus').textContent = k.source === 'user' ? `Using your own key (api_id ${k.apiId}).`
    : k.source === 'builtin' ? `Using the key built into this copy (api_id ${k.apiId}).`
    : 'No app key yet: enter your own below to be able to sign in.';
  $('chaveIntro').textContent = k.source === 'none'
    ? 'This build does not include an app key. Register your own at my.telegram.org (API development tools) and paste api_id and api_hash below.'
    : 'Tele2Drive talks to Telegram with an app key (api_id and api_hash) registered at my.telegram.org. This build ships with one; you can use your own instead.';
  $('chaveDetalhes').open = k.source !== 'builtin';
  $('btLimparChave').disabled = k.source !== 'user';
}
const recarregarEstado = () => chamar(null, 'estado').then((x) => x && render(x));
async function salvarChave(idEl, hashEl, botao, primeiraVez) {
  const id = $(idEl).value.trim();
  const hash = $(hashEl).value.trim();
  if (!id || !hash) return toast('Fill in both api_id and api_hash.', true);
  if (!primeiraVez && !confirm('Save this app key? If you are signed in, you will be signed out and will have to scan the QR code again.')) return;
  const cartao = $(idEl).closest('.cartao');
  const erroEl = cartao && cartao.querySelector('.erro-inline');
  if (erroEl) erroEl.classList.add('oculto');
  const rotulo = botao && botao.textContent;
  if (primeiraVez && botao) { botao.disabled = true; botao.textContent = 'Checking with Telegram...'; }
  try {
    if (primeiraVez) {
      // Ask Telegram first: a wrong key would otherwise leave the user staring at a QR code
      // that never loads, with no hint about what is wrong.
      const r = await api.validarChaveApi(id, hash);
      if (!r.ok) {
        if (erroEl) { erroEl.textContent = r.error; erroEl.classList.remove('oculto'); }
        toast(r.error, true);
        return;
      }
    }
    if (await chamar(botao, 'salvarChaveApi', id, hash)) {
      $(idEl).value = ''; $(hashEl).value = '';
      toast('App key accepted. Scan the QR code to sign in.');
      editandoChave = false;
      telaAtual = 'unidade';       // the drive screen now shows the QR code
      qrPedido = false;            // let the QR code start on the next update
      carregarOpcoes(); recarregarEstado();
    }
  } finally {
    if (primeiraVez && botao) { botao.disabled = false; if (rotulo) botao.textContent = rotulo; }
  }
}
$('btSalvarChave').onclick = () => salvarChave('apiId', 'apiHash', $('btSalvarChave'), false);
$('btSalvarChaveLogin').onclick = () => salvarChave('apiIdLogin', 'apiHashLogin', $('btSalvarChaveLogin'), !(estado && estado.hasApi));
$('btTrocarChave').onclick = () => { editandoChave = true; recarregarEstado(); };
$('btCancelarChave').onclick = () => { $('apiHashLogin').value = ''; editandoChave = false; qrPedido = false; recarregarEstado(); };
$('btLimparChave').onclick = async () => {
  if (!confirm('Go back to the key built into this copy? You will be signed out if you are logged in.')) return;
  if (await chamar($('btLimparChave'), 'limparChaveApi')) {
    toast('Back to the built-in key.');
    carregarOpcoes(); recarregarEstado();
  }
};

// ---------- optional encryption ----------
function renderCifra(c) {
  if (!c) return;
  $('cifraNova').classList.toggle('oculto', c.existe);
  $('cifraDesbloq').classList.toggle('oculto', !c.precisaSenha);
  $('cifraAtiva').classList.toggle('oculto', !(c.existe && c.desbloqueada));
  if (document.activeElement !== $('optCifrar')) $('optCifrar').checked = c.ligado;
  $('cifraStatus').textContent = !c.existe ? 'Off.'
    : c.precisaSenha ? 'This account has encrypted files. Enter the password to open them on this computer.'
    : c.ligado ? '🔒 On: the next uploaded files are encrypted.' : 'Off for the next uploads (files already encrypted still open).';
}
const limpaSenhas = () => ['cifraSenha1', 'cifraSenha2', 'cifraSenhaDesbloq', 'cifraAtual', 'cifraNova1', 'cifraNova2'].forEach((id) => { $(id).value = ''; });
$('btCifraLigar').onclick = async () => {
  if ($('cifraSenha1').value.length < 6) return toast('The password must be at least 6 characters.', true);
  if ($('cifraSenha1').value !== $('cifraSenha2').value) return toast('The two passwords are not the same.', true);
  if (!confirm('Write this password down somewhere safe. If you forget it, nobody can open the encrypted files. Turn on encryption?')) return;
  if (await chamar($('btCifraLigar'), 'cifraLigar', $('cifraSenha1').value)) { limpaSenhas(); toast('Encryption on.'); }
};
$('btCifraDesbloq').onclick = async () => {
  if (await chamar($('btCifraDesbloq'), 'cifraDesbloquear', $('cifraSenhaDesbloq').value)) { limpaSenhas(); toast('Password accepted: the encrypted files open here now.'); }
};
$('optCifrar').onchange = async () => {
  const r = await chamar(null, $('optCifrar').checked ? 'cifraLigar' : 'cifraDesligar', '');
  if (r) toast($('optCifrar').checked ? 'The next files will be encrypted.' : 'Encryption off for the next uploads.');
};
$('btCifraTrocar').onclick = async () => {
  if ($('cifraNova1').value !== $('cifraNova2').value) return toast('The two new passwords are not the same.', true);
  if (await chamar($('btCifraTrocar'), 'cifraTrocar', $('cifraAtual').value, $('cifraNova1').value)) { limpaSenhas(); toast('Password changed.'); }
};
$('btBackup').onclick = async () => { if (await chamar($('btBackup'), 'backup')) toast('Index saved to the channel.'); };
$('btDados').onclick = () => api.abrirDados();
$('btLimparPrevias').onclick = async () => { if (await chamar($('btLimparPrevias'), 'limparPrevias')) toast('Read cache cleared.'); };
$('btSair').onclick = async () => {
  if (!confirm('Sign out? The drive will be unmounted. The files stay in the Telegram channel.')) return;
  await chamar($('btSair'), 'sair');
};

// ---------- sync ----------
const quando = (t) => (t ? new Date(t).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }) : '');
function renderSync(sy) {
  if (!sy) return;
  const st = $('syncStatus');
  if (sy.rodando) {
    const p = sy.progresso;
    st.textContent = p ? `Syncing "${p.conversa}"... ${p.vistos} checked, ${p.novos} new` : 'Syncing...';
  } else if (sy.ultimo) st.textContent = `Last sync: ${quando(sy.ultimo)} · ${sy.marcadas} chat(s) selected`;
  else st.textContent = sy.marcadas ? `${sy.marcadas} chat(s) selected. Click Sync now.` : 'Not synced yet. Select the chats below and click Sync now.';
  $('syncBarra').classList.toggle('oculto', !sy.rodando);
  $('btSincronizar').disabled = !!sy.rodando;
  if (document.activeElement !== $('optSyncAuto')) $('optSyncAuto').checked = sy.auto;
  if (!agendaMexida) {
    $('syncModo').value = sy.modo;
    const si = $('syncIntervalo');
    if (![...si.options].some((x) => Number(x.value) === sy.intervaloMin)) si.add(new Option(`${sy.intervaloMin} minutes`, String(sy.intervaloMin)));
    si.value = String(sy.intervaloMin);
    $('syncHorario').value = sy.horario;
    atualizaAgenda();
  }
  $('syncProxima').textContent = !sy.auto ? 'Automatic sync is off.' : !sy.marcadas ? 'Select at least one chat for automatic sync to work.' : sy.proxima ? `Next sync: ${quando(Math.max(sy.proxima, Date.now()))}` : '';
  desenharPastas(sy.pastas || []);
}
let pastasAssin = '';
function desenharPastas(lista) {
  const assin = JSON.stringify(lista);
  if (assin === pastasAssin) return;
  pastasAssin = assin;
  const el = $('listaPastas');
  if (!lista.length) { el.innerHTML = '<p class="vazio">No folders yet. Create a folder in the drive or a private channel on Telegram.</p>'; return; }
  el.innerHTML = '';
  for (const p of lista) {
    const row = document.createElement('div');
    row.className = 'conv';
    row.innerHTML = '<span class="t"></span><span class="tag"></span>';
    row.querySelector('.t').textContent = p.path.slice(1) + (p.title && p.title !== p.path.slice(1) ? `  (channel "${p.title}")` : '');
    row.querySelector('.tag').textContent = p.apagado ? 'channel deleted on Telegram' : p.off ? 'out of the drive' : `${p.arquivos} file(s) · synced`;
    if (p.off && !p.apagado) {
      const b = document.createElement('button');
      b.className = 'sec'; b.textContent = 'Bring back';
      b.onclick = async () => { if (await chamar(b, 'reativarPasta', p.chave)) toast('Folder back in the drive. The files show up as they load.'); };
      row.appendChild(b);
    }
    if (p.off || p.apagado) {
      const f = document.createElement('button');
      f.className = 'sec'; f.textContent = 'Remove from list';
      f.onclick = async () => {
        if (!confirm(`Remove "${p.path.slice(1)}" from this list? The Telegram channel is not touched: if it still exists with files, they stay there.`)) return;
        if (await chamar(f, 'esquecerPasta', p.chave)) toast('Removed from the list.');
      };
      row.appendChild(f);
    }
    el.appendChild(row);
  }
}
const rotulo = { salvas: 'Saved Messages', canal: 'Channel', grupo: 'Group' };
function desenharConversas() {
  const lista = $('listaConv');
  const f = $('filtroConv').value.trim().toLowerCase();
  lista.innerHTML = '';
  const mostrar = conversas.filter((c) => !f || c.title.toLowerCase().includes(f));
  if (!mostrar.length) { lista.innerHTML = '<p class="vazio">No chats found.</p>'; return; }
  for (const c of mostrar) {
    const el = document.createElement('label');
    el.className = 'conv';
    el.innerHTML = '<input type="checkbox"><span class="t"></span><span class="tag"></span>';
    el.querySelector('input').checked = c.on;
    el.querySelector('input').onchange = (e) => { c.on = e.target.checked; };
    el.querySelector('.t').textContent = c.title;
    el.querySelector('.tag').textContent = [rotulo[c.kind], c.kind !== 'salvas' && c.criador ? 'yours' : '', c.jaSincronizada ? 'synced' : ''].filter(Boolean).join(' · ');
    lista.appendChild(el);
  }
}
async function carregarConversas() {
  if (!signedIn(estado) || chatRequest) return;
  const request = Symbol();
  chatRequest = request;
  $('listaConv').innerHTML = '<p class="vazio">Loading your chats...</p>';
  try {
    const response = await api.conversas();
    if (chatRequest !== request) return;
    if (!response.ok || !Array.isArray(response.data)) {
      $('listaConv').innerHTML = '<p class="vazio">Could not load the chats.</p>';
      if (response.error) toast(response.error, true);
      return;
    }
    conversas = response.data;
    desenharConversas();
  } catch {
    if (chatRequest === request) $('listaConv').innerHTML = '<p class="vazio">Could not load the chats.</p>';
  } finally {
    if (chatRequest === request) chatRequest = null;
  }
}
const escolha = () => (conversas || []).map(({ key, title, kind, ref, on }) => ({ key, title, kind, ref, on }));
$('filtroConv').addEventListener('input', () => conversas && desenharConversas());
$('btMarcarMeus').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = c.kind === 'salvas' || c.criador; }); desenharConversas(); };
$('btDesmarcar').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = false; }); desenharConversas(); };
$('btSalvarConv').onclick = async () => { if (conversas && await chamar($('btSalvarConv'), 'salvarSync', { conversas: escolha() })) toast('Selection saved.'); };
$('optSyncAuto').onchange = () => chamar(null, 'salvarSync', { conversas: [], auto: $('optSyncAuto').checked });
let agendaMexida = false;
function atualizaAgenda() {
  $('lblIntervalo').classList.toggle('oculto', $('syncModo').value !== 'intervalo');
  $('lblHorario').classList.toggle('oculto', $('syncModo').value !== 'horario');
}
for (const id of ['syncModo', 'syncIntervalo', 'syncHorario']) $(id).addEventListener('input', () => { agendaMexida = true; atualizaAgenda(); });
$('btSalvarAgenda').onclick = async () => {
  const r = await chamar($('btSalvarAgenda'), 'salvarSync', { conversas: [], auto: $('optSyncAuto').checked, modo: $('syncModo').value, intervaloMin: Number($('syncIntervalo').value), horario: $('syncHorario').value });
  if (r) { agendaMexida = false; toast($('syncModo').value === 'horario' ? `Schedule saved: every day at ${$('syncHorario').value}.` : 'Schedule saved.'); }
};
$('btSincronizar').onclick = async () => {
  if (conversas && !(await chamar($('btSincronizar'), 'salvarSync', { conversas: escolha() }))) return;
  if (conversas && !conversas.some((c) => c.on)) return toast('Select at least one chat.', true);
  if (await chamar($('btSincronizar'), 'sincronizar')) toast('Syncing... the files show up in the Telegram folder of the drive.');
};
$('btBuscar').onclick = async () => {
  const r = await chamar($('btBuscar'), 'buscarMudancas');
  if (r !== null) toast(r === true ? 'Changes from the other computer applied.' : 'Everything is already the same.');
};

api.aoMudarEstado(render);
api.aoBackup((state) => {
  if (estado) estado = { ...estado, backupState: state };
  backups.report(state);
});
chamar(null, 'estado').then((s) => s && render(s));

// --- newer version banner --------------------------------------------------------------------
function mostrarAtualizacao(r) {
  const caixa = $('avisoAtualizacao');
  if (!r?.disponivel) { caixa.classList.add('oculto'); return; }
  caixa.dataset.versao = r.versao;
  $('txtAtualizacao').textContent = `Version ${r.versao} is available — you have ${r.atual}.`;
  caixa.classList.remove('oculto');
}
async function checarAtualizacao(forcar = false, botao = null) {
  const r = await chamar(botao, 'verificarAtualizacao', forcar);
  if (!r) return;
  mostrarAtualizacao(r);
  if (forcar && !r.disponivel) toast(r.semRelease ? 'No stable release is published yet.' : `No newer stable release than v${r.atual}.`);
}
$('btChecarAtualizacao').onclick = () => checarAtualizacao(true, $('btChecarAtualizacao'));
$('btBaixarAtualizacao').onclick = () => chamar($('btBaixarAtualizacao'), 'abrirAtualizacao');
$('btIgnorarAtualizacao').onclick = async () => {
  const caixa = $('avisoAtualizacao');
  const versao = caixa.dataset.versao;
  caixa.classList.add('oculto');
  if (versao) await chamar(null, 'ignorarAtualizacao', versao);
};
checarAtualizacao();

// Used by build/verify-login-flow.js, which loads this page in a hidden window.
export { render, salvarChave, checarAtualizacao };
