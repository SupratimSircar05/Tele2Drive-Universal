'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MAX_ENTRY_SIZE = 64 * 1024;
const MAX_PATH_DEPTH = 256;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/i;

// Plaintext records: 4-byte JSON metadata length, metadata, and exactly size
// bytes for a file. Directories have no data. There is one top-level entry.
// The encrypted container supplies the authenticated end of the archive.
function validPart(part) {
  if (typeof part !== 'string' || !part || part === '.' || part === '..' ||
      !part.isWellFormed() || /[/\u0000]/.test(part)) return false;
  if (process.platform !== 'win32') return true;
  return !/[<>:"\\|?*\u0000-\u001f]/.test(part) && !/[ .]$/.test(part) &&
    !WINDOWS_RESERVED.test(part.split('.')[0].trimEnd());
}

function contains(directory, location) {
  const relative = path.relative(directory, location);
  return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function sameEntry(before, after) {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
    before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

function parseMountPoints(mountInfo) {
  const points = new Set();
  for (const line of mountInfo.split('\n')) {
    const mountPoint = line.split(' ')[4];
    if (mountPoint?.startsWith('/')) {
      points.add(mountPoint.replace(/\\(040|011|012|134)/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))));
    }
  }
  return points;
}

async function linuxMountPoints() {
  if (process.platform !== 'linux') return new Set();
  try {
    return parseMountPoints(await fsp.readFile('/proc/self/mountinfo', 'utf8'));
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return new Set();
    throw error;
  }
}

function describe(parts, type, size) {
  if (parts.length > MAX_PATH_DEPTH || parts.some(part => !validPart(part))) {
    throw new Error('The backup contains a path that is unsupported on this filesystem.');
  }
  const bytes = Buffer.from(JSON.stringify(type === 'file' ? { parts, type, size } : { parts, type }));
  if (bytes.length > MAX_ENTRY_SIZE) throw new Error('A backup path is too long.');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

async function* fileBytes(location, before, signal) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
  const handle = await fsp.open(location, flags);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !sameEntry(before, opened)) throw new Error(`File changed during backup: ${location}`);
    let remaining = before.size;
    if (remaining > 0) {
      const stream = handle.createReadStream({ autoClose: false, signal, end: before.size - 1 });
      for await (const bytes of stream) {
        remaining -= bytes.length;
        yield bytes;
      }
    }
    if (remaining !== 0 || !sameEntry(before, await handle.stat())) {
      throw new Error(`File changed during backup: ${location}`);
    }
  } finally {
    await handle.close();
  }
}

async function* archiveTree({ location, info, rootName, kind, excluded, stats, signal, mountPoints }) {
  // Bind mounts may have the same st_dev as the selected source.
  const mounts = mountPoints ?? await linuxMountPoints();
  async function* entry(absolute, parts, known) {
    signal?.throwIfAborted();
    if (excluded.some(directory => contains(directory, absolute))) {
      if (kind === 'image') throw new Error(`Backup set contains an excluded location: ${absolute}`);
      stats.skipped++;
      return;
    }
    if (absolute !== location && mounts.has(absolute)) {
      if (kind === 'image') throw new Error(`Backup set contains a filesystem boundary: ${absolute}`);
      stats.skipped++;
      return;
    }
    const before = known || await fsp.lstat(absolute);
    if (before.dev !== info.dev || (!before.isFile() && !before.isDirectory())) {
      if (kind === 'image') throw new Error(`Backup set contains a link, special entry, or filesystem boundary: ${absolute}`);
      stats.skipped++;
      return;
    }
    const resolved = await fsp.realpath(absolute);
    if (!contains(location, resolved) || excluded.some(directory => contains(directory, resolved))) {
      throw new Error(`Source path changed during backup: ${absolute}`);
    }
    if (before.isFile()) {
      if (!Number.isSafeInteger(before.size) || before.size < 0) throw new Error(`Unsupported file size: ${absolute}`);
      stats.files++;
      yield describe(parts, 'file', before.size);
      yield* fileBytes(resolved, before, signal);
      return;
    }
    stats.directories++;
    yield describe(parts, 'directory');
    const names = await fsp.readdir(resolved, { encoding: 'buffer' });
    for (const bytes of names) {
      const name = decoder.decode(bytes);
      if (!validPart(name)) throw new Error(`Unsupported filename in source folder: ${resolved}`);
      yield* entry(path.join(resolved, name), [...parts, name]);
    }
    const after = await fsp.lstat(resolved);
    if (!after.isDirectory() || !sameEntry(before, after)) {
      throw new Error(`Folder changed during backup: ${absolute}`);
    }
  }

  yield* entry(location, [rootName], info);
}

function readEntry(bytes) {
  let entry;
  try {
    entry = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new Error('The backup contains invalid archive metadata.');
  }
  const { parts, type, size } = entry || {};
  if (!Array.isArray(parts) || !parts.length || parts.length > MAX_PATH_DEPTH ||
      parts.some(part => !validPart(part)) ||
      !['file', 'directory'].includes(type) ||
      (type === 'file' && (!Number.isSafeInteger(size) || size < 0))) {
    throw new Error('The backup contains an unsafe path or unsupported archive entry.');
  }
  return { parts, type, size };
}

async function extractTree(reader, staging, signal, stats) {
  let root;
  while (await reader.fill()) {
    signal?.throwIfAborted();
    const length = (await reader.read(4)).readUInt32BE();
    if (!length || length > MAX_ENTRY_SIZE) throw new Error('The backup contains invalid archive metadata.');
    const { parts, type, size } = readEntry(await reader.read(length));
    if (!root) {
      if (parts.length !== 1) throw new Error('The backup is missing its top-level entry.');
      root = parts[0];
    } else if (parts[0] !== root || parts.length === 1) {
      throw new Error('The backup contains more than one top-level entry.');
    }
    const target = path.join(staging, ...parts);
    if (!contains(staging, target)) throw new Error('The backup contains an unsafe path.');
    if (type === 'directory') {
      await fsp.mkdir(target, { mode: 0o700 });
      stats.directories++;
    } else {
      const file = fs.createWriteStream(target, { flags: 'wx', mode: 0o600 });
      await pipeline(Readable.from(reader.pieces(size), { objectMode: false }), file, { signal });
      stats.files++;
    }
  }
  if (!root) throw new Error('The backup contains no files or folders.');
  return root;
}

module.exports = { archiveTree, contains, extractTree, parseMountPoints };
