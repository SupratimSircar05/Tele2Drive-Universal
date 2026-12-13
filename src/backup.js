'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { archiveTree, contains, extractTree } = require('./backup-archive');
const { ByteReader, checkedPassphrase, decryptBackup, encryptBackup, readHeader } = require('./backup-container');
const { getBackup, putBackup } = require('./backup-transfer');

async function protectedLocations(engine) {
  const previewCache = engine?._pastaCache?.();
  const folders = [
    engine?.dataDir,
    engine?.profileDir,
    engine?.mounter?.cacheDir,
    previewCache && path.join(previewCache, 'previas'),
  ].filter(value => typeof value === 'string' && value);
  const resolved = await Promise.all(folders.map(folder => fsp.realpath(folder).catch(() => path.resolve(folder))));
  const mounted = engine?.mounter?.path;
  return [...new Set([...folders.map(folder => path.resolve(folder)), ...resolved, ...(mounted ? [mounted] : [])])];
}

function localPath(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new Error('Choose a valid local path.');
  }
  if (process.platform === 'win32') {
    const windows = value.replace(/\//g, '\\');
    if (/^\\\\[?.]\\/.test(windows) || /^[a-z]:(?:[^\\]|$)/i.test(windows)) {
      throw new Error('Choose a file or directory using a normal filesystem path.');
    }
  }
  return path.resolve(value);
}

function assertOutsideProtected(location, protectedDirs) {
  if (protectedDirs.some(directory => contains(directory, location))) {
    throw new Error('Choose a location outside the Tele2Drive profile, cache, and mounted drive.');
  }
}

async function ensureAbsent(location) {
  try {
    await fsp.lstat(location);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('The restore destination already exists. Choose a new folder path.');
}

async function createBackup({ engine, kind, source, remote, passphrase, signal, onProgress }) {
  signal?.throwIfAborted();
  const password = checkedPassphrase(passphrase);
  if (!['files', 'image'].includes(kind)) throw new Error('Choose a file backup or native image backup.');
  const sourcePath = localPath(source);
  const excluded = await protectedLocations(engine);
  assertOutsideProtected(sourcePath, excluded);
  const info = await fsp.lstat(sourcePath);
  if (!info.isDirectory() && !info.isFile()) {
    throw new Error('Choose a regular file or folder. Symbolic links and special files cannot be used as backup roots.');
  }
  const location = await fsp.realpath(sourcePath);
  assertOutsideProtected(location, excluded);
  const rootName = path.basename(sourcePath) || 'filesystem-root';
  const stats = { files: 0, directories: 0, skipped: 0 };
  const archive = archiveTree({ location, info, rootName, kind, excluded, stats, signal });
  let bytes = 0;
  let sourceFailure;
  async function* upload() {
    try {
      for await (const chunk of encryptBackup(archive, kind, password, signal)) {
        bytes += chunk.length;
        onProgress?.({ phase: 'uploading', bytes });
        yield chunk;
      }
    } catch (error) {
      sourceFailure = error;
      throw error;
    }
  }
  const stream = Readable.from(upload(), { objectMode: false });
  try {
    await putBackup(engine, remote, stream, signal);
    return { kind, remote, bytes, ...stats };
  } catch (error) {
    throw sourceFailure || error;
  } finally {
    stream.destroy();
  }
}

async function restoreBackup({ engine, remote, destination, passphrase, signal, onProgress }) {
  signal?.throwIfAborted();
  const password = checkedPassphrase(passphrase);
  const requested = localPath(destination);
  const excluded = await protectedLocations(engine);
  assertOutsideProtected(requested, excluded);
  await ensureAbsent(requested);
  const parent = await fsp.realpath(path.dirname(requested));
  const target = path.join(parent, path.basename(requested));
  assertOutsideProtected(target, excluded);
  await ensureAbsent(target);
  const staging = await fsp.mkdtemp(path.join(parent, '.tele2drive-backup-'));
  let input;
  let bytes = 0;
  try {
    input = await getBackup(engine, remote, signal);
    const encrypted = new ByteReader(input, (count) => {
      bytes += count;
      onProgress?.({ phase: 'downloading', bytes });
    });
    const { header, kind } = await readHeader(encrypted);
    const plaintext = decryptBackup(encrypted, header, password, signal);
    const stats = { files: 0, directories: 0 };
    let root;
    try {
      root = await extractTree(new ByteReader(plaintext), staging, signal, stats);
    } finally {
      await plaintext.return();
    }
    signal?.throwIfAborted();
    // Atomic mkdir reserves the destination without replacing an existing
    // folder. The already-authenticated top-level item moves as one entry.
    await fsp.mkdir(target, { mode: 0o700 });
    try {
      signal?.throwIfAborted();
      await fsp.rename(path.join(staging, root), path.join(target, root));
    } catch (error) {
      await fsp.rmdir(target).catch(() => {});
      throw error;
    }
    await fsp.rmdir(staging).catch(() => {});
    return { kind, remote, destination: target, bytes, ...stats };
  } catch (error) {
    try {
      await fsp.rm(staging, { recursive: true, force: true, maxRetries: 3 });
    } catch (cleanupError) {
      throw new Error(`Could not remove the incomplete restore at ${staging}. ${error.message}`, { cause: cleanupError });
    }
    throw error;
  } finally {
    input?.destroy();
  }
}

module.exports = { createBackup, restoreBackup };
