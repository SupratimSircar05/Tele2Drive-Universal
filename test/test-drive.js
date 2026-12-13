'use strict';
// The real WebDAV server uses a disk-backed test double for Telegram.
// TELE2DRIVE_TEST_NATIVE=1 also exercises rclone with the host filesystem driver.
const fs = require('fs');
const fsp = fs.promises; // na unidade montada use SEMPRE async: o mesmo processo serve os arquivos
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const http = require('http');
const { execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { promisify } = require('node:util');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');
const { Mounter, freeLetters, findRclone } = require('../src/mount');
const { INSTALL_COMMAND, canUseFsKit, installedRclone, isFsKitApprovalError } = require('../src/mount-setup');

class FakeStorage {
  constructor(dir) { this.dir = dir; this.n = 1; this.uploads = 0; this.deleted = []; fs.mkdirSync(dir, { recursive: true }); }
  async uploadFile(local, name, caption, onP) { const id = this.n++; fs.copyFileSync(local, path.join(this.dir, String(id))); this.uploads++; onP && onP(1); return { msgId: id, size: fs.statSync(local).size }; }
  novoEnvio() { const ch = []; return { escrever: async (b) => { ch.push(Buffer.from(b)); }, concluir: async () => { const id = this.n++; const d = Buffer.concat(ch); fs.writeFileSync(path.join(this.dir, String(id)), d); this.uploads++; return { msgId: id, size: d.length }; }, cancelar() {} }; }
  async deleteMessages(ids) { for (const id of ids) { fs.rmSync(path.join(this.dir, String(id)), { force: true }); this.deleted.push(id); } }
  async *readRange(pt, s, e) { const id = typeof pt === 'object' ? pt.msgId : pt; const fd = fs.openSync(path.join(this.dir, String(id)), 'r'); try { let pos = s; while (pos <= e) { const len = Math.min(1 << 20, e - pos + 1); const b = Buffer.alloc(len); const r = fs.readSync(fd, b, 0, len, pos); if (!r) break; yield b.subarray(0, r); pos += r; } } finally { fs.closeSync(fd); } }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha1').update(b).digest('hex');

function testManagedMountTools(base) {
  const installed = path.join(fs.realpathSync(base), 'a custom Tele2Drive prefix');
  const current = path.join(installed, 'current');
  const cli = path.join(current, 'cli', 'backend', 'src');
  const asar = path.join(current, 'gui', 'Tele2Drive Universal.app', 'Contents', 'Resources', 'app.asar', 'src');
  fs.mkdirSync(cli, { recursive: true });
  fs.mkdirSync(asar, { recursive: true });
  const managed = path.join(installed, 'deps', 'rclone', process.platform === 'win32' ? 'rclone.exe' : 'rclone');
  fs.mkdirSync(path.dirname(managed), { recursive: true });
  fs.writeFileSync(managed, 'fixture executable', { mode: 0o755 });
  const marker = path.join(current, '.install-id');
  fs.writeFileSync(marker, 'other/repository\nv1.0.0\n');
  assert.strictEqual(installedRclone([cli, asar]), null);
  fs.writeFileSync(marker, 'SupratimSircar05/Tele2Drive-Universal\r\nv1.0.0-beta.9\r\nmacos-arm64\r\n');
  assert.deepStrictEqual(installedRclone([cli]), { path: managed, source: 'installer' });
  assert.deepStrictEqual(installedRclone([asar]), { path: managed, source: 'installer' });
  assert.strictEqual(installedRclone([asar], installed), null);
  const location = path.join(cli, 'mount-setup.js');
  fs.copyFileSync(require.resolve('../src/mount-setup'), location);
  const installedSetup = require(location);
  const old = process.env.TELE2DRIVE_RCLONE;
  try {
    delete process.env.TELE2DRIVE_RCLONE;
    assert.deepStrictEqual(installedSetup.resolveRclone(), { path: managed, source: 'installer' });
    const external = path.join(base, 'system tools', path.basename(managed));
    fs.mkdirSync(path.dirname(external), { recursive: true });
    fs.copyFileSync(managed, external);
    const receipt = path.join(path.dirname(managed), 'receipt.json');
    fs.writeFileSync(receipt, JSON.stringify({ external_path: external, version: 'v1.76.1', platform: process.platform }));
    assert.deepStrictEqual(installedSetup.resolveRclone(), { path: managed, source: 'installer' });
    fs.rmSync(managed);
    assert.deepStrictEqual(installedSetup.resolveRclone(), { path: external, source: 'installer-system' });
    fs.writeFileSync(receipt, JSON.stringify({ external_path: process.execPath }));
    assert.strictEqual(installedRclone([cli]), null);
    process.env.TELE2DRIVE_RCLONE = process.execPath;
    assert.deepStrictEqual(installedSetup.resolveRclone(), { path: process.execPath, source: 'override' });
    process.env.TELE2DRIVE_RCLONE = path.join(installed, 'missing');
    assert.deepStrictEqual(installedSetup.resolveRclone(), { path: null, source: 'override' });
  } finally {
    if (old === undefined) delete process.env.TELE2DRIVE_RCLONE;
    else process.env.TELE2DRIVE_RCLONE = old;
  }
  assert.strictEqual(canUseFsKit('24.3.0'), false);
  assert.strictEqual(canUseFsKit('24.4.0'), true);
  assert.strictEqual(canUseFsKit('25.0.0'), true);
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8').includes(INSTALL_COMMAND));
  console.log('OK: installer-managed dependency lookup and receipt reuse for GUI and CLI, explicit override, and Apple backend version gate');
}

async function testMacFsKitErrorPriority(base) {
  assert.ok(isFsKitApprovalError('macFUSE (local) is not enabled'));
  assert.ok(!isFsKitApprovalError('mount stopped before calling Init: %!w(<nil>)'));
  assert.ok(!isFsKitApprovalError('The VFS cache is not enabled'));
  if (process.platform === 'win32') return;
  const binary = path.join(base, 'rclone-mac-error-fixture');
  const token = 'fixture-webdav-password';
  const specific = 'macFUSE extension io.macfuse.app.fsmodule.macfuse is not enabled';
  const generic = 'mount stopped before calling Init: %!w(<nil>)';
  const script = `#!/bin/sh\nprintf '%s\\n' '${specific}' >&2\nprintf '%s\\n' '${generic}' >&2\nprintf '%s\\n' '${token}' >&2\nexit 1\n`;
  fs.writeFileSync(binary, script, { mode: 0o700 });
  const log = [];
  const mounter = new Mounter({ cacheDir: path.join(base, 'error-cache'), log: (...args) => log.push(args.join(' ')) });
  mounter.mountSetup = () => ({ ready: true, rclone: { path: binary }, driver: { status: 'approval-unverified', backend: 'fskit' } });
  const options = { mountPath: path.join(base, 'failed mount'), port: 1234, token };
  await assert.rejects(mounter.mount(options), /macOS reported that a macFUSE extension is off.+By Category.+File System Extensions.+FSKit Modules.+macFUSE and macFUSE \(local\).+Done/);
  assert.strictEqual(mounter.setupError, specific);
  assert.strictEqual(mounter.setupErrorKind, 'fskit-approval');
  assert.ok(log.some((line) => line.includes(generic)));
  assert.ok(log.some((line) => line.includes('[redacted]')) && log.every((line) => !line.includes(token)));
  fs.writeFileSync(binary, `#!/bin/sh\nprintf '%s\\n' '${generic}' >&2\nexit 1\n`, { mode: 0o700 });
  await assert.rejects(mounter.mount(options), /The mount stopped before opening the drive\..+By Category.+File System Extensions.+FSKit Modules.+macFUSE and macFUSE \(local\).+Done/);
  assert.strictEqual(mounter.setupError, generic);
  assert.strictEqual(mounter.setupErrorKind, 'fskit-init');
  console.log('OK: FSKit retry remains available, with friendly messages and original diagnostics for specific approval and generic startup failures');
}

async function testDetachedFsKitUnmount(base) {
  if (process.platform === 'win32') return;

  function childProcess(killAllowed = true) {
    const child = new EventEmitter();
    child.pid = 1234;
    child.signals = [];
    child.destroyedPipes = 0;
    child.stdout = { destroy: () => { child.destroyedPipes++; } };
    child.stderr = { destroy: () => { child.destroyedPipes++; } };
    child.unref = () => { child.unreferenced = true; };
    child.kill = (signal) => {
      child.signals.push(signal);
      if (!killAllowed && signal === 'SIGKILL') { child.emit('error', new Error('fixture signal denied')); return false; }
      return true;
    };
    return child;
  }

  async function mountFixture(name, { cache = false, killAllowed = true } = {}) {
    const target = path.join(base, name);
    await fsp.mkdir(target);
    const before = await fsp.lstat(target, { bigint: true });
    const mounter = new Mounter({ cacheDir: path.join(base, 'fs-kit-test-cache') });
    const child = childProcess(killAllowed);
    const errors = [];
    const waits = [];
    mounter._watchProcess(child, (error) => errors.push(error.message));
    mounter.path = target;
    mounter.mode = 'rclone';
    if (!cache) mounter.directMountDirectory = { target, before };
    mounter._waitForExit = async (_stopped, ms) => { waits.push(ms); return false; };
    return { mounter, child, target, errors, waits };
  }

  const detached = await mountFixture('detached FSKit mount');
  const firstStop = detached.mounter.unmount();
  const secondStop = detached.mounter.unmount();
  await assert.rejects(detached.mounter.mount({}), /already stopping/);
  await Promise.all([firstStop, secondStop]);
  assert.deepStrictEqual(detached.waits, [7000, 2000]);
  assert.deepStrictEqual(detached.child.signals, ['SIGINT', 'SIGKILL']);
  assert.strictEqual(detached.mounter.mounted, null);
  assert.strictEqual(detached.mounter.proc, null);
  assert.strictEqual(detached.child.destroyedPipes, 2);
  assert.strictEqual(detached.child.unreferenced, true);

  const next = childProcess();
  let unexpected = 0;
  detached.mounter.onUnexpectedExit = () => { unexpected++; };
  detached.mounter._watchProcess(next, (error) => { throw error; });
  detached.mounter.path = detached.target;
  detached.child.emit('close', 0);
  await Promise.resolve();
  assert.strictEqual(detached.mounter.proc, next);
  assert.strictEqual(detached.mounter.path, detached.target);
  assert.strictEqual(unexpected, 0);
  next.emit('close', 0);
  await Promise.resolve();

  const attached = await mountFixture('still attached FSKit mount');
  await fsp.rename(attached.target, attached.target + ' underlying');
  await fsp.mkdir(attached.target);
  const cached = await mountFixture('cached FSKit mount', { cache: true });
  const signalDenied = await mountFixture('undelivered FSKit signal', { killAllowed: false });
  for (const fixture of [attached, cached, signalDenied]) {
    await assert.rejects(fixture.mounter.unmount(), /rclone did not exit/);
    assert.strictEqual(fixture.mounter.mounted.path, fixture.target);
    assert.strictEqual(fixture.mounter.proc, fixture.child);
    assert.strictEqual(fixture.child.destroyedPipes, 0);
    fixture.child.emit('close', 0);
  }
  assert.deepStrictEqual(signalDenied.errors, ['fixture signal denied']);
  console.log('OK: direct FSKit recovers after the original directory returns and termination is sent; cached and attached mounts stay guarded');
}

async function testOverlappingPuts(server, storage, port, headers) {
  const url = `http://127.0.0.1:${port}`;
  const put = (p, body) => fetch(url + p, { method: 'PUT', headers, body });
  const read = async (p) => (await fetch(url + p, { headers })).text();
  const originalHooks = server.ganchos;

  for (const { name, olderBytes, newerFails = false } of [
    { name: 'empty', olderBytes: '' },
    { name: 'nonempty', olderBytes: 'superseded file bytes' },
    { name: 'failed', olderBytes: 'surviving file bytes', newerFails: true },
  ]) {
    const oldPath = `/OLDER-${name}`;
    const newPath = oldPath.toLowerCase();
    let announce, resume;
    const waiting = new Promise((resolve) => { announce = resolve; });
    const paused = new Promise((resolve) => { resume = resolve; });
    server.ganchos = { ...originalHooks, async canalPara(p) {
      if (p === oldPath) { announce(); await paused; }
      if (p === newPath && newerFails) throw Object.assign(new Error('Fixture upload denied'), { code: 'EPERM' });
      return null;
    } };
    const deletions = storage.deleted.length;
    const older = put(oldPath, olderBytes);
    try {
      await waiting;
      assert.strictEqual((await put(newPath, 'newest file bytes')).status, newerFails ? 403 : 201);
      resume();
      const response = await older;
      assert.strictEqual(response.status, newerFails ? 201 : 204);
      assert.strictEqual(await response.text(), '');
      assert.strictEqual(await read(newPath), newerFails ? olderBytes : 'newest file bytes');
      assert.strictEqual(storage.deleted.length - deletions, !newerFails && olderBytes ? 1 : 0);
      assert.strictEqual(server.activePuts.size, 0);
    } finally {
      resume();
      await older.catch(() => {});
      server.ganchos = originalHooks;
    }
  }

  assert.strictEqual((await put('/older-empty', '')).status, 204);
  assert.strictEqual(await read('/older-empty'), '');
  for (const name of ['empty', 'nonempty', 'failed']) {
    const response = await fetch(`${url}/older-${name}`, { method: 'DELETE', headers });
    assert.strictEqual(response.status, 204);
  }
  console.log('OK: later successful PUTs retain their exact bytes, superseded parts are cleaned, and subsequent truncation still works');
}

(async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'teledisco-test-'));
  const index = new IndexStore(path.join(base, 'indice.json'));
  const storage = new FakeStorage(path.join(base, 'fake-telegram'));
  const token = 'tok' + Date.now();
  const server = new DriveServer({ index, storage, tmpDir: path.join(base, 'temp'), token, log: console.log });
  const port = await server.listen(0);
  console.log('servidor na porta', port);

  try {
    testManagedMountTools(base);
    await testMacFsKitErrorPriority(base);
    await testDetachedFsKitUnmount(base);
    // 1) testes HTTP diretos
    const H = { Authorization: `Bearer ${token}` };
    let r = await fetch(`http://127.0.0.1:${port}/`, { method: 'PROPFIND', headers: { ...H, Depth: '1' } });
    assert.strictEqual(r.status, 207);
    r = await fetch(`http://127.0.0.1:${port}/`, { method: 'PROPFIND' });
    assert.strictEqual(r.status, 401, 'sem token deve recusar');
    const basic = Buffer.from(`tele2drive:${token}`).toString('base64');
    r = await fetch(`http://127.0.0.1:${port}/`, { method: 'PROPFIND', headers: { Authorization: `Basic ${basic}` } });
    assert.strictEqual(r.status, 207);
    const otherHost = await new Promise((resolve, reject) => {
      http.request({ host: '127.0.0.1', port, method: 'PROPFIND', headers: { ...H, Host: 'other.example' } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject).end();
    });
    assert.strictEqual(otherHost, 421);
    r = await fetch(`http://127.0.0.1:${port}/Pasta%20A`, { method: 'MKCOL', headers: H });
    assert.strictEqual(r.status, 201);
    const data = crypto.randomBytes(3 * 1024 * 1024 + 123);
    r = await fetch(`http://127.0.0.1:${port}/Pasta%20A/arquivo%20%C3%A7.bin`, { method: 'PUT', headers: H, body: data });
    assert.strictEqual(r.status, 201);
    r = await fetch(`http://127.0.0.1:${port}/Pasta%20A/arquivo%20%C3%A7.bin`, { method: 'PUT', headers: { ...H, 'If-None-Match': '*' }, body: 'overwrite' });
    assert.strictEqual(r.status, 412);
    r = await fetch(`http://127.0.0.1:${port}/Pasta%20A/arquivo%20%C3%A7.bin`, { headers: { ...H, Range: 'bytes=1048570-2097160' } });
    assert.strictEqual(r.status, 206);
    const part = Buffer.from(await r.arrayBuffer());
    assert.ok(part.equals(data.subarray(1048570, 2097161)), 'range incorreto');
    r = await fetch(`http://127.0.0.1:${port}/Pasta%20A/arquivo%20%C3%A7.bin`, { method: 'MOVE', headers: { ...H, Destination: `http://127.0.0.1:${port}/Pasta%20A/renomeado.bin` } });
    assert.strictEqual(r.status, 201);
    assert.ok(index.get('/Pasta A/renomeado.bin') && !index.get('/Pasta A/arquivo ç.bin'));
    assert.strictEqual(storage.uploads, 1, 'mover não pode reenviar');
    console.log('OK: HTTP (PROPFIND, MKCOL, PUT, Range, MOVE, Bearer and Basic authentication, host validation, no overwrite)');

    const startUpload = storage.novoEnvio.bind(storage);
    let uploaded = 0;
    let release;
    const finished = new Promise((resolve) => { release = resolve; });
    storage.novoEnvio = (...args) => {
      const stream = startUpload(...args);
      const complete = stream.concluir;
      stream.concluir = async (...details) => {
        if (++uploaded === 2) release();
        await finished;
        return complete(...details);
      };
      return stream;
    };
    const raceResults = await Promise.all(['first', 'second'].map((body) => fetch(`http://127.0.0.1:${port}/race`, {
      method: 'PUT', headers: { ...H, 'If-None-Match': '*' }, body,
    })));
    storage.novoEnvio = startUpload;
    assert.deepStrictEqual(raceResults.map((response) => response.status).sort(), [201, 412]);
    const winner = raceResults[0].status === 201 ? 'first' : 'second';
    r = await fetch(`http://127.0.0.1:${port}/race`, { headers: H });
    assert.strictEqual(await r.text(), winner);
    assert.strictEqual(storage.deleted.length, 1, 'the losing upload must be cleaned up');
    r = await fetch(`http://127.0.0.1:${port}/race`, { method: 'DELETE', headers: H });
    assert.strictEqual(r.status, 204);
    console.log('OK: concurrent create-only uploads retain one file and clean up the losing upload');
    await testOverlappingPuts(server, storage, port, H);

    if (process.env.TELE2DRIVE_TEST_RCLONE === '1') {
      const rclone = findRclone();
      assert.ok(rclone, 'rclone must be installed for TELE2DRIVE_TEST_RCLONE');
      const downloaded = path.join(base, 'rclone-download.bin');
      const config = path.join(base, 'empty-rclone.conf');
      fs.writeFileSync(config, '');
      await promisify(execFile)(rclone, [
        'copyto', ':webdav:Pasta A/renomeado.bin', downloaded,
        `--webdav-url=http://127.0.0.1:${port}/`, `--config=${config}`,
      ], { env: { ...process.env, RCLONE_WEBDAV_BEARER_TOKEN: token }, timeout: 30_000 });
      assert.deepStrictEqual(fs.readFileSync(downloaded), data);
      console.log('OK: rclone WebDAV backend authenticated and downloaded the exact bytes');
    }

    if (process.env.TELE2DRIVE_TEST_NATIVE !== '1') return;

    // 2) montagem real
    const letter = process.platform === 'win32' ? (await freeLetters()).at(-1) : null;
    const mounter = new Mounter({ cacheDir: path.join(base, 'cache'), log: (...a) => console.log(...a) });
    const m = await mounter.mount({ letter, mountPath: path.join(base, 'mount'), port, token, label: 'TeleDiscoTeste', cacheSizeGB: 1 });
    console.log('montado', m);
    try {
      const root = m.path;
      const ls = await fsp.readdir(root);
      // macOS can create this volume metadata immediately after a local FSKit mount.
      const entries = process.platform === 'darwin' ? ls.filter(name => name !== '.fseventsd') : ls;
      assert.deepStrictEqual(entries, ['Pasta A']);
      const got = await fsp.readFile(path.join(root, 'Pasta A', 'renomeado.bin'));
      assert.strictEqual(sha(got), sha(data), 'leitura pela unidade difere');
      console.log('OK: leitura pela unidade', letter);

      await fsp.mkdir(path.join(root, 'Nova Pasta', 'Sub'), { recursive: true });
      const big = crypto.randomBytes(12 * 1024 * 1024);
      const note = Buffer.from('olá TeleDisco');
      await fsp.writeFile(path.join(root, 'Nova Pasta', 'Sub', 'grande.dat'), big);
      await fsp.writeFile(path.join(root, 'nota.txt'), note);
      await fsp.rename(path.join(root, 'nota.txt'), path.join(root, 'Nova Pasta', 'nota-movida.txt'));
      // espera o write-back do rclone enviar
      for (let i = 0; i < 60; i++) {
        const n = index.get('/Nova Pasta/Sub/grande.dat');
        const t = index.get('/Nova Pasta/nota-movida.txt');
        if (n && n.size === big.length && t && t.size === note.length && !index.get('/nota.txt')) break;
        await sleep(500);
      }
      const n = index.get('/Nova Pasta/Sub/grande.dat');
      assert.ok(n && n.size === big.length, 'arquivo grande não chegou ao índice');
      const chunks = [];
      for (const p of n.parts) for await (const b of storage.readRange(p, 0, p.size - 1)) chunks.push(b);
      assert.strictEqual(sha(Buffer.concat(chunks)), sha(big), 'conteúdo enviado difere');
      const renamed = index.get('/Nova Pasta/nota-movida.txt');
      assert.ok(renamed && renamed.size === note.length, 'renomear entre pastas falhou');
      const movedChunks = [];
      for (const p of renamed.parts) for await (const b of storage.readRange(p, 0, p.size - 1)) movedChunks.push(b);
      assert.deepStrictEqual(Buffer.concat(movedChunks), note);
      console.log('OK: escrita, pastas e mover pela unidade');

      await fsp.rm(path.join(root, 'Nova Pasta'), { recursive: true, force: true });
      for (let i = 0; i < 40 && index.get('/Nova Pasta'); i++) await sleep(500);
      assert.ok(!index.get('/Nova Pasta'), 'apagar pasta falhou');
      console.log('OK: apagar pasta; mensagens apagadas:', storage.deleted.length);
      assert.ok(!fs.existsSync(path.join(base, 'temp')), 'envio direto não pode criar pasta temporária');
      const cacheBytes = fs.existsSync(path.join(base, 'cache')) ? fs.readdirSync(path.join(base, 'cache'), { recursive: true }).map((f) => { try { const st = fs.statSync(path.join(base, 'cache', f)); return st.isFile() ? st.size : 0; } catch { return 0; } }).reduce((a, b) => a + b, 0) : 0;
      assert.strictEqual(cacheBytes, 0, 'modo direto não pode guardar cache no disco');
      console.log('OK: nada gravado no disco local (sem temp e sem cache)');
    } finally {
      await mounter.unmount();
    }
    console.log('\nTODOS OS TESTES PASSARAM');
  } finally {
    await server.close();
    index.saveNow();
    fs.rmSync(base, { recursive: true, force: true });
  }
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
