'use strict';
// Mount loopback WebDAV with rclone and the host filesystem driver.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { contains, inspectMountSetup, isFsKitApprovalError, resolveRclone, winfspInstalled } = require('./mount-setup');

const isWindows = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const fskitSettings = 'Open System Settings → General → Login Items & Extensions → Extensions → By Category. Click the info button beside File System Extensions (FSKit Modules on some macOS versions). Turn on macFUSE and macFUSE (local), then click Done. Try mounting again.';

function findRclone(explicit, mountRoot) { return resolveRclone(explicit, mountRoot).path; }

// Do not synchronously access a mount served by this process.
const driveExists = (letter) => new Promise((resolve) => {
  if (!isWindows) { resolve(false); return; }
  const timer = setTimeout(() => resolve(true), 3000);
  fs.promises.access(letter + ':\\').then(() => resolve(true), (error) => {
    resolve(!['ENOENT', 'ENODEV'].includes(error.code));
  }).finally(() => clearTimeout(timer));
});

async function freeLetters(skip) {
  if (!isWindows) return [];
  const letters = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const used = await Promise.all(letters.map((letter) => letter === skip || driveExists(letter)));
  return letters.filter((_, index) => !used[index]);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function prepareDirectory(destination, protectedDirs) {
  if (typeof destination !== 'string' || !path.isAbsolute(destination)) {
    throw new Error('Choose an absolute path to an empty mount folder.');
  }
  const target = path.resolve(destination);
  if (target === path.parse(target).root) throw new Error('Choose an empty folder inside the filesystem.');
  const fsp = fs.promises;
  for (const dir of protectedDirs) {
    if (contains(target, dir) || contains(dir, target)) throw new Error('Choose a mount folder outside the profile and cache.');
  }
  await fsp.mkdir(target, { recursive: true });
  const before = await fsp.lstat(target);
  if (!before.isDirectory() || before.isSymbolicLink()) throw new Error('Choose a real mount folder.');
  const realTarget = await fsp.realpath(target);
  for (const dir of protectedDirs) {
    const realDir = await fsp.realpath(dir).catch(() => path.resolve(dir));
    if (contains(realTarget, realDir) || contains(realDir, realTarget)) {
      throw new Error('Choose a mount folder outside the profile and cache.');
    }
  }
  const dh = await fsp.opendir(realTarget);
  try {
    if (await dh.read()) throw new Error('The mount folder must be empty.');
  } finally {
    await dh.close();
  }
  return { target: realTarget, before };
}

/**
 * O rclone cria uma pasta de cache por montagem (o endereço muda a cada vez), e as antigas nunca eram
 * reaproveitadas: em versões anteriores isso enchia o disco C:. Apaga as pastas antigas que não têm
 * nenhum envio pendente ("Dirty"). Devolve {apagados, bytes, mantidas}.
 */
async function limparCacheAntigo(cacheDir, manter) {
  const fsp = fs.promises;
  const r = { apagados: 0, bytes: 0, mantidas: 0 };
  const meta = path.join(cacheDir, 'vfsMeta'), dados = path.join(cacheDir, 'vfs');
  let pastas = [];
  try { pastas = await fsp.readdir(dados); } catch { return r; }
  const tamanho = async (d) => { let t = 0; try { for (const e of await fsp.readdir(d, { withFileTypes: true, recursive: true })) if (e.isFile()) { try { t += (await fsp.stat(path.join(e.parentPath || e.path, e.name))).size; } catch {} } } catch {} return t; };
  const temPendente = async (d) => {
    try {
      for (const e of await fsp.readdir(d, { withFileTypes: true, recursive: true })) {
        if (!e.isFile()) continue;
        const txt = await fsp.readFile(path.join(e.parentPath || e.path, e.name), 'utf8').catch(() => '');
        if (/"Dirty":\s*true/.test(txt)) return true;
      }
    } catch {}
    return false;
  };
  for (const p of pastas) {
    if (manter && p === manter) continue;
    if (await temPendente(path.join(meta, p))) { r.mantidas++; continue; }
    r.bytes += await tamanho(path.join(dados, p));
    await fsp.rm(path.join(dados, p), { recursive: true, force: true }).catch(() => {});
    await fsp.rm(path.join(meta, p), { recursive: true, force: true }).catch(() => {});
    r.apagados++;
  }
  return r;
}

class Mounter {
  constructor({ rclonePath, cacheDir, dataDir, log }) {
    this.rclonePath = rclonePath;
    this.cacheDir = path.resolve(cacheDir);
    this.dataDir = dataDir && path.resolve(dataDir);
    this.log = log || (() => {});
    this.proc = null;
    this.mode = null;
    this.letter = null;
    this.path = null;
    this.starting = null;
    this.setup = null;
    this.setupChecked = 0;
    this.setupError = null;
    this.setupErrorKind = null;
    this.verifiedBackend = null;
  }

  mountSetup(refresh = false) {
    // Once mounted, keep the lookup from probing a PATH symlink into our own drive.
    if (!this.setup || (!this.path && (refresh || Date.now() - this.setupChecked > 3000))) {
      this.setup = inspectMountSetup(this.rclonePath, this.path);
      this.setupChecked = Date.now();
    }
    const { driver, rclone, ready } = this.setup;
    const verified = driver.status === 'approval-unverified' && driver.backend === this.verifiedBackend;
    return { ready, rclone, driver: verified ? { ...driver, status: 'ready' } : driver, error: this.setupError, errorKind: this.setupErrorKind };
  }

  hasRclone() { return !!this.mountSetup().rclone.path; }

  get mounted() {
    return this.path ? { path: this.path, letter: this.letter, mode: this.mode } : null;
  }

  async mount(options) {
    if (this.mounted) return this.mounted;
    if (this.starting || this.proc) throw new Error('A mount is already starting or stopping.');
    const start = { cancelled: false };
    this.starting = start;
    try {
      return await this._mount(options, start);
    } finally {
      if (this.starting === start) this.starting = null;
    }
  }

  async _mount({ letter, mountPath, port, token, label, cacheSizeGB, comCache }, start) {
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || typeof token !== 'string' || !token) {
      throw new Error('A running authenticated WebDAV server is required.');
    }
    const setup = this.mountSetup(true);
    if (!setup.rclone.path) {
      throw new Error(setup.rclone.source === 'override'
        ? 'TELE2DRIVE_RCLONE does not name an executable. Correct the path or unset it, then restart.'
        : 'The mount tool is missing. Run the Tele2Drive installer to set it up. WebDAV is available now.');
    }
    if (!setup.ready) {
      const issue = setup.driver.status === 'access-denied' ? 'This user cannot access /dev/fuse.'
        : setup.driver.status === 'missing-device' ? 'The host has not exposed /dev/fuse.'
          : `${setup.driver.name} is missing.`;
      throw new Error(`${issue} Run the Tele2Drive installer to check mount setup. WebDAV is available now.`);
    }
    let target, mountPoint, before;
    if (isWindows) {
      letter = String(letter || 'T').trim().toUpperCase().replace(/:$/, '');
      if (!/^[D-Z]$/.test(letter)) throw new Error('Choose a drive letter between D and Z.');
      if (await driveExists(letter)) throw new Error(`Drive ${letter}: is already in use.`);
      mountPoint = letter + ':';
      target = mountPoint + '\\';
    } else {
      ({ target, before } = await prepareDirectory(mountPath, [this.cacheDir, this.dataDir].filter(Boolean)));
      mountPoint = target;
    }
    if (start.cancelled) throw new Error('Mount cancelled.');
    this.setupError = null;
    this.setupErrorKind = null;

    // Never place the temporary/cache directory on the drive this process serves.
    const tmpRclone = path.join(this.cacheDir, 'tmp');
    fs.mkdirSync(tmpRclone, { recursive: true, mode: 0o700 });
    // An empty config isolates the app from the user's other rclone remotes.
    const conf = path.join(this.cacheDir, 'rclone-vazio.conf');
    fs.writeFileSync(conf, '', { mode: 0o600 });
    const args = [
      'mount', ':webdav:', mountPoint,
      `--webdav-url=http://127.0.0.1:${port}/`,
      '--webdav-vendor=other',
      `--temp-dir=${tmpRclone}`,
      ...(comCache ? ['--vfs-cache-mode=full', `--vfs-cache-max-size=${cacheSizeGB || 10}G`, '--vfs-cache-max-age=168h', '--vfs-write-back=3s'] : ['--vfs-cache-mode=off']),
      '--vfs-read-chunk-size=16M', '--vfs-read-chunk-size-limit=256M', '--buffer-size=1M',
      '--dir-cache-time=10s', '--poll-interval=0', '--timeout=2h', '--contimeout=30s',
      '--low-level-retries=20', '--transfers=2',
      `--cache-dir=${this.cacheDir}`,
      ...(isWindows || isMac ? [`--volname=${label || 'Tele2Drive Universal'}`] : []),
      ...(isWindows ? ['-o', 'FileSystemName=Tele2Drive'] : []),
      ...(setup.driver.backend === 'fskit' ? ['-o', 'backend=fskit', '-o', 'local', '--noapplexattr'] : []),
      '--log-level=NOTICE', '--no-checksum', `--config=${conf}`,
    ];
    this.log('Mounting with rclone at', mountPoint, comCache ? '(disk cache enabled)' : '(direct upload)');
    const helperPath = setup.driver.helper && [path.dirname(setup.driver.helper), process.env.PATH].filter(Boolean).join(path.delimiter);
    const proc = spawn(setup.rclone.path, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env, TMPDIR: tmpRclone, TEMP: tmpRclone, TMP: tmpRclone,
        ...(helperPath ? { PATH: helperPath } : {}),
        RCLONE_WEBDAV_BEARER_TOKEN: token,
      },
    });
    this.proc = proc;
    let lastError = '';
    let approvalError = '';
    let initError = '';
    const finished = new Promise((resolve) => {
      proc.once('error', (error) => { lastError = error.message; resolve(); });
      proc.once('close', resolve);
    });
    this.stopped = finished;
    let exited = false;
    finished.then((code) => {
      exited = true;
      if (this.proc !== proc) return;
      const wasMounted = !!this.path;
      this.proc = null; this.path = null; this.mode = null; this.letter = null;
      if (wasMounted && this.stopping !== proc && this.onUnexpectedExit) this.onUnexpectedExit(code);
    });
    const noise = /can't change size without --vfs-cache-mode|is recommended for this remote|symlinks not supported|have no hashes in common/i;
    const logLine = (value) => {
      const line = value.trim().split(token).join('[redacted]');
      if (!line || noise.test(line)) return;
      lastError = line;
      if (setup.driver.backend === 'fskit') {
        if (isFsKitApprovalError(line)) approvalError = line;
        if (/mount stopped before calling Init/i.test(line)) initError = line;
      }
      this.log('[rclone]', line);
    };
    for (const output of [proc.stdout, proc.stderr]) {
      let pending = '';
      output.setEncoding('utf8');
      output.on('data', (chunk) => {
        const lines = (pending + chunk).split(/\r?\n/);
        pending = lines.pop();
        for (const line of lines) logLine(line);
      });
      output.on('end', () => logLine(pending));
    }
    const timeout = Date.now() + 30000;
    try {
      while (Date.now() < timeout && !exited && !start.cancelled) {
        const ready = isWindows ? await driveExists(letter) : await fs.promises.lstat(target)
          .then((current) => current.dev !== before.dev || current.ino !== before.ino, () => false);
        if (ready && !exited && !start.cancelled) {
          this.mode = 'rclone'; this.letter = isWindows ? letter : null; this.path = target;
          this.verifiedBackend = setup.driver.backend;
          return this.mounted;
        }
        if (!exited && !start.cancelled) await Promise.race([finished, sleep(250)]);
      }
      if (start.cancelled) throw new Error('Mount cancelled.');
      this.verifiedBackend = null;
      this.setupError = (approvalError || initError || lastError).slice(0, 500) || 'The drive did not appear before the mount timed out.';
      if (approvalError) {
        this.setupErrorKind = 'fskit-approval';
        throw new Error(`macOS reported that a macFUSE extension is off. ${fskitSettings}`);
      }
      if (initError) {
        this.setupErrorKind = 'fskit-init';
        throw new Error(`The mount stopped before opening the drive. ${fskitSettings}`);
      }
      throw new Error(`Could not mount the drive. ${this.setupError}`);
    } catch (error) {
      await this.unmount();
      throw error;
    }
  }

  async unmount() {
    if (this.starting) this.starting.cancelled = true;
    const proc = this.proc;
    const stopped = this.stopped;
    if (!proc) return;
    // rclone handles SIGINT by detaching the FUSE mount on POSIX.
    this.stopping = proc;
    try { proc.kill(isWindows ? 'SIGTERM' : 'SIGINT'); } catch {}
    let timer;
    const done = await Promise.race([stopped.then(() => true), new Promise((resolve) => {
      timer = setTimeout(resolve, 7000, false);
    })]);
    clearTimeout(timer);
    if (!done) {
      try { proc.kill('SIGKILL'); } catch {}
      let forcedTimer;
      await Promise.race([stopped, new Promise((resolve) => { forcedTimer = setTimeout(resolve, 2000); })]);
      clearTimeout(forcedTimer);
    }
    if (this.stopping === proc) this.stopping = null;
    if (this.proc === proc) throw new Error('rclone did not exit. Close programs using the mount and retry.');
  }
}

module.exports = { Mounter, winfspInstalled, freeLetters, driveExists, limparCacheAntigo, contains, findRclone };
