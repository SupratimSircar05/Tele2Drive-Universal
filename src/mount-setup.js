'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPOSITORY = 'SupratimSircar05/Tele2Drive-Universal';
const INSTALL_COMMAND = `uv run --no-project https://raw.githubusercontent.com/${REPOSITORY}/main/install.py`;
const WINDOWS = process.platform === 'win32';
const RCLONE_NAME = WINDOWS ? 'rclone.exe' : 'rclone';
const SYSTEM_PATHS = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/usr/bin', '/bin'];
const MACFUSE = '/Library/Filesystems/macfuse.fs';
const LOCAL_FSKIT_ID = 'io.macfuse.app.fsmodule.macfuse-local';

function contains(directory, location) {
  const relative = path.relative(directory, location);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function executable(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
}

function readInstallerFile(file) {
  try {
    const info = fs.lstatSync(file);
    return info.isFile() && info.size <= 4096 ? fs.readFileSync(file, 'utf8') : '';
  } catch { return ''; }
}

function installationStarts() {
  let executablePath = process.execPath;
  try { executablePath = fs.realpathSync(executablePath); } catch {}
  return [__dirname, path.dirname(executablePath)];
}

function installedRclone(starts = installationStarts(), mountRoot) {
  const usable = (file) => (!mountRoot || !contains(mountRoot, file)) && executable(file);
  for (const start of starts) {
    if (!path.isAbsolute(start)) continue;
    let dir = start;
    for (let i = 0; i < 10; i++) {
      const parent = path.dirname(dir);
      if (parent === dir) break;
      if (path.basename(dir) === 'current' && (!mountRoot || !contains(mountRoot, dir))
          && readInstallerFile(path.join(dir, '.install-id')).split(/\r?\n/, 1)[0] === REPOSITORY) {
        const component = path.join(parent, 'deps', 'rclone');
        if (!mountRoot || !contains(mountRoot, component)) {
          const binary = path.join(component, RCLONE_NAME);
          if (usable(binary)) return { path: binary, source: 'installer' };
          const receipt = readInstallerFile(path.join(component, 'receipt.json'));
          let external;
          try { external = JSON.parse(receipt || '{}')?.external_path; } catch {}
          if (typeof external === 'string' && (WINDOWS ? path.basename(external).toLowerCase() : path.basename(external)) === RCLONE_NAME && usable(external)) {
            return { path: external, source: 'installer-system' };
          }
        }
      }
      dir = parent;
    }
  }
  return null;
}

function resolveRclone(explicit, mountRoot) {
  const safeExecutable = (file) => !!file && (!mountRoot || !contains(mountRoot, file)) && executable(file);
  const override = process.env.TELE2DRIVE_RCLONE;
  if (override) return { path: safeExecutable(override) ? override : null, source: 'override' };
  const managed = installedRclone(undefined, mountRoot);
  if (managed) return managed;
  if (safeExecutable(explicit)) return { path: explicit, source: 'bundled' };
  const userRoot = process.env.LOCALAPPDATA;
  const extra = WINDOWS ? [
    userRoot && path.join(userRoot, 'Microsoft', 'WinGet', 'Links'),
    userRoot && path.join(userRoot, 'Programs', 'rclone'),
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'scoop', 'shims'),
  ] : SYSTEM_PATHS;
  const dirs = [...(process.env.PATH || '').split(path.delimiter), ...extra].filter((dir) => dir && path.isAbsolute(dir));
  const system = dirs.map((dir) => path.join(dir, RCLONE_NAME)).find(safeExecutable);
  return { path: system || null, source: system ? 'system' : 'missing' };
}

function winfspInstalled() {
  if (!WINDOWS) return false;
  const systemDrive = process.env.SystemDrive || 'C:';
  const dll = { x64: 'winfsp-x64.dll', arm64: 'winfsp-a64.dll', ia32: 'winfsp-x86.dll' }[process.arch];
  if (!dll) return false;
  const roots = [
    process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.ProgramW6432,
    path.join(`${systemDrive}${path.sep}`, 'Program Files (x86)'),
    path.join(`${systemDrive}${path.sep}`, 'Program Files'),
  ].filter(Boolean);
  if (roots.some((root) => fs.existsSync(path.join(root, 'WinFsp', 'bin', dll)))) return true;
  const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  for (const view of ['32', '64']) {
    let values;
    try {
      values = execFileSync(reg, ['query', 'HKLM\\SOFTWARE\\WinFsp', `/reg:${view}`], {
        windowsHide: true, encoding: 'utf8', timeout: 500, maxBuffer: 32768, stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch { continue; }
    for (const match of values.matchAll(/^\s*(?:SxsDir|InstallDir)\s+REG_(?:EXPAND_)?SZ\s+(.+)$/gim)) {
      const location = match[1].trim().replace(/%([^%]+)%/g, (text, key) => process.env[key] || text);
      if (path.isAbsolute(location) && fs.existsSync(path.join(location, 'bin', dll))) return true;
    }
  }
  return false;
}

function canUseFsKit(darwinRelease = os.release()) {
  const [major, minor] = darwinRelease.split('.').map(Number);
  return major > 24 || (major === 24 && minor >= 4);
}

function isFsKitApprovalError(line) {
  return /\b(?:macfuse|fskit|extension|module)\b.{0,160}\b(?:not enabled|disabled by the user)\b/i.test(line);
}

function macDriver() {
  const contents = path.join(MACFUSE, 'Contents');
  const resources = path.join(contents, 'Resources');
  const installed = fs.existsSync(path.join(contents, 'Info.plist')) && executable(path.join(resources, 'mount_macfuse'));
  const localPlugin = path.join(resources, 'macfuse.app', 'Contents', 'Extensions', `${LOCAL_FSKIT_ID}.appex`, 'Contents', 'Info.plist');
  const fskit = installed && canUseFsKit() && fs.existsSync(localPlugin);
  return { name: 'macFUSE', status: installed ? 'approval-unverified' : 'missing', backend: fskit ? 'fskit' : 'kernel' };
}

function linuxDriver(mountRoot) {
  const dirs = [...(process.env.PATH || '').split(path.delimiter), ...SYSTEM_PATHS].filter(path.isAbsolute);
  const helper = ['fusermount3', 'fusermount'].flatMap((name) => dirs.map((dir) => path.join(dir, name)))
    .find((file) => (!mountRoot || !contains(mountRoot, file)) && executable(file));
  if (!helper) return { name: 'FUSE', status: 'missing-helper' };
  try {
    if (!fs.statSync('/dev/fuse').isCharacterDevice()) return { name: 'FUSE', status: 'missing-device' };
    const fd = fs.openSync('/dev/fuse', 'r+');
    fs.closeSync(fd);
  } catch (error) {
    return { name: 'FUSE', status: error.code === 'ENOENT' || error.code === 'ENODEV' ? 'missing-device' : 'access-denied' };
  }
  return { name: 'FUSE', status: 'ready', helper };
}

function inspectMountSetup(explicit, mountRoot) {
  const rclone = resolveRclone(explicit, mountRoot);
  let driver;
  switch (process.platform) {
    case 'win32': driver = { name: 'WinFsp', status: winfspInstalled() ? 'ready' : 'missing' }; break;
    case 'darwin': driver = macDriver(); break;
    case 'linux': driver = linuxDriver(mountRoot); break;
    default: driver = { name: 'Filesystem driver', status: 'unsupported' };
  }
  const ready = !!rclone.path && (driver.status === 'ready' || driver.status === 'approval-unverified');
  return { ready, rclone, driver };
}

module.exports = { INSTALL_COMMAND, canUseFsKit, contains, installedRclone, inspectMountSetup, isFsKitApprovalError, resolveRclone, winfspInstalled };
