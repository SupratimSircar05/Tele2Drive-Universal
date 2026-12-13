'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const { createBackup, restoreBackup } = require('../src/backup');
const { encryptBackup } = require('../src/backup-container');
const { putBackup } = require('../src/backup-transfer');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');

const PHRASE = 'fixture backup passphrase for independent encryption';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tele2drive-backup-test-'));
  const index = new IndexStore(path.join(dir, 'index.json'));
  const telegram = new Map();
  let next = 1;
  const server = new DriveServer({
    index,
    token: 'fixture-loopback-password',
    storage: {
      novoEnvio() {
        const chunks = [];
        return {
          escrever: async (bytes) => chunks.push(Buffer.from(bytes)),
          concluir: async () => {
            const msgId = next++;
            const content = Buffer.concat(chunks);
            telegram.set(msgId, content);
            return { msgId, size: content.length };
          },
          cancelar() {},
        };
      },
      async *readRange(part, start, end) {
        const bytes = telegram.get(part.msgId);
        for (let offset = start; offset <= end; offset += 16381) {
          yield bytes.subarray(offset, Math.min(offset + 16381, end + 1));
        }
      },
      async deleteMessages(ids) {
        for (const id of ids) telegram.delete(id);
      },
    },
  });
  await server.listen();
  t.after(async () => {
    await server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const engine = { webdavConnection: () => ({ url: `http://127.0.0.1:${server.port}/`, password: server.token }) };
  return { dir, engine, index, telegram };
}

async function assertClean(dir, destination) {
  await assert.rejects(fs.lstat(destination), { code: 'ENOENT' });
  assert.ok(!(await fs.readdir(dir)).some(name => name.startsWith('.tele2drive-backup-')));
}

test('encrypted backup and restore preserve a multi-record file tree and exclude the profile', async (t) => {
  const { dir, engine, index, telegram } = await fixture(t);
  const source = path.join(dir, 'Selectéd folder');
  const destination = path.join(dir, 'restored folder');
  await fs.mkdir(path.join(source, 'nested', 'empty folder'), { recursive: true });
  const content = crypto.randomBytes(2 * 1024 * 1024 + 31);
  await fs.writeFile(path.join(source, 'nested', 'data ç.bin'), content);
  await fs.writeFile(path.join(source, 'empty'), '');
  engine.dataDir = path.join(source, 'profile');
  await fs.mkdir(engine.dataDir);
  await fs.writeFile(path.join(engine.dataDir, 'excluded.txt'), 'private profile fixture');
  const options = { engine, remote: '/file fixture.t2dbackup', passphrase: PHRASE };
  const uploadProgress = [];
  const created = await createBackup({ ...options, kind: 'files', source, onProgress: (value) => uploadProgress.push(value) });
  assert.equal(created.files, 2);
  assert.equal(created.directories, 3);
  assert.equal(created.skipped, 1);
  assert.equal(uploadProgress.at(-1).bytes, created.bytes);
  const remote = index.get(options.remote);
  assert.equal(remote.size, created.bytes);
  const stored = telegram.get(remote.parts[0].msgId);
  assert.ok(!stored.includes(Buffer.from('Selectéd folder')));
  assert.ok(!stored.includes(content.subarray(0, 64)));

  await assert.rejects(createBackup({ ...options, kind: 'files', source }), /already exists/i);
  await assert.rejects(createBackup({ ...options, kind: 'files', source: engine.dataDir }), /outside the Tele2Drive/);
  const downloadProgress = [];
  const restored = await restoreBackup({ ...options, destination, onProgress: (value) => downloadProgress.push(value) });
  assert.equal(restored.kind, 'files');
  assert.equal(restored.bytes, created.bytes);
  assert.equal(downloadProgress.at(-1).bytes, restored.bytes);
  const root = path.join(destination, path.basename(source));
  assert.deepEqual(await fs.readFile(path.join(root, 'nested', 'data ç.bin')), content);
  assert.equal((await fs.stat(path.join(root, 'empty'))).size, 0);
  assert.ok((await fs.stat(path.join(root, 'nested', 'empty folder'))).isDirectory());
  await assert.rejects(fs.lstat(path.join(root, 'profile')), { code: 'ENOENT' });
  await assert.rejects(restoreBackup({ ...options, destination }), /already exists/i);
});

test('native image file and native backup set preserve file bytes and folder layout', async (t) => {
  const { dir, engine } = await fixture(t);
  const nativeSet = path.join(dir, 'Native Backup Set');
  const nativeImage = path.join(nativeSet, 'original image.vhdx');
  const content = crypto.randomBytes(1024 * 1024 + 15);
  await fs.mkdir(nativeSet);
  await fs.writeFile(nativeImage, content);
  await fs.writeFile(path.join(nativeSet, 'catalog.xml'), '<catalog/>');
  for (const [name, source] of [['file', nativeImage], ['set', nativeSet]]) {
    const remote = `/${name}.t2dbackup`;
    const destination = path.join(dir, 'restore-' + name);
    assert.equal((await createBackup({ engine, passphrase: PHRASE, kind: 'image', source, remote })).kind, 'image');
    assert.equal((await restoreBackup({ engine, passphrase: PHRASE, remote, destination })).kind, 'image');
    const actual = name === 'set'
      ? path.join(destination, path.basename(nativeSet), path.basename(nativeImage))
      : path.join(destination, path.basename(nativeImage));
    assert.deepEqual(await fs.readFile(actual), content);
    if (name === 'set') assert.equal(await fs.readFile(path.join(path.dirname(actual), 'catalog.xml'), 'utf8'), '<catalog/>');
  }
});

test('linked directories are skipped for file backups and rejected in native backup sets', async (t) => {
  const { dir, engine, index } = await fixture(t);
  const source = path.join(dir, 'Selected');
  const outside = path.join(dir, 'Outside');
  const destination = path.join(dir, 'new restore');
  await fs.mkdir(source);
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'do-not-read'), 'outside the selected source');
  await fs.symlink(outside, path.join(source, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  const options = { engine, remote: '/links.t2dbackup', passphrase: PHRASE };
  const created = await createBackup({ ...options, kind: 'files', source });
  assert.equal(created.skipped, 1);
  await restoreBackup({ ...options, destination });
  assert.deepEqual(await fs.readdir(path.join(destination, 'Selected')), []);
  const remote = '/native-links.t2dbackup';
  await assert.rejects(createBackup({ ...options, remote, kind: 'image', source }), /link, special entry/);
  assert.ok(!index.get(remote));
});

test('wrong passphrase, corruption, truncation, and appended bytes never publish a destination', async (t) => {
  const { dir, engine, index, telegram } = await fixture(t);
  const source = path.join(dir, 'protected.bin');
  const destination = path.join(dir, 'new restore');
  const size = 1024 * 1024 + 31;
  await fs.writeFile(source, crypto.randomBytes(size));
  const remote = '/protected.t2dbackup';
  await createBackup({ engine, kind: 'files', source, remote, passphrase: PHRASE });
  await assert.rejects(restoreBackup({ engine, remote, destination, passphrase: PHRASE + 'wrong' }), /passphrase/i);
  await assertClean(dir, destination);
  const bytes = telegram.get(index.get(remote).parts[0].msgId);
  const modified = Buffer.from(bytes);
  modified[modified.length - 1] ^= 8;
  const cases = [
    [modified, /modified/i],
    [bytes.subarray(0, -16), /truncated/i],
    [Buffer.concat([bytes, Buffer.from('trailing')]), /unexpected data/i],
  ];
  for (const [i, [payload, message]] of cases.entries()) {
    const bad = `/bad-${i}.t2dbackup`;
    await putBackup(engine, bad, Readable.from([payload]));
    await assert.rejects(restoreBackup({ engine, remote: bad, destination, passphrase: PHRASE }), message);
    await assertClean(dir, destination);
  }
});

test('a correctly encrypted malicious archive cannot escape staging or overwrite files', async (t) => {
  const { dir, engine } = await fixture(t);
  const encode = (value) => {
    const content = Buffer.from(JSON.stringify(value));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(content.length);
    return Buffer.concat([length, content]);
  };
  const sentinel = path.join(dir, 'sentinel');
  await fs.writeFile(sentinel, 'intact');
  const destination = path.join(dir, 'no restore');
  const root = encode({ parts: ['root'], type: 'directory' });
  const entries = [
    [root, encode({ parts: ['root', '..', '..', 'sentinel'], type: 'file', size: 3 }), Buffer.from('bad')],
    [root, encode({ parts: ['root', 'symlink'], type: 'symlink', target: dir })],
    [root, encode({ parts: ['root', 'duplicate'], type: 'file', size: 0 }), encode({ parts: ['root', 'duplicate'], type: 'file', size: 0 })],
  ];
  for (const [i, entry] of entries.entries()) {
    const remote = `/unsafe-${i}.t2dbackup`;
    const container = encryptBackup(Readable.from(entry), 'files', PHRASE);
    await putBackup(engine, remote, Readable.from(container));
    await assert.rejects(restoreBackup({ engine, remote, destination, passphrase: PHRASE }));
    await assertClean(dir, destination);
    assert.equal(await fs.readFile(sentinel, 'utf8'), 'intact');
  }
});

test('transfer cancellation leaves no published backup or restored folder', async (t) => {
  const { dir, engine, index } = await fixture(t);
  const source = path.join(dir, 'cancellable.bin');
  await fs.writeFile(source, crypto.randomBytes(3 * 1024 * 1024));
  const destination = path.join(dir, 'cancelled restore');
  const remote = '/cancelled.t2dbackup';
  const create = { engine, kind: 'files', source, remote, passphrase: PHRASE };
  const upload = new AbortController();
  await assert.rejects(createBackup({
    ...create,
    signal: upload.signal,
    onProgress: ({ bytes }) => { if (bytes > 1024 * 1024) upload.abort(); },
  }), { name: 'AbortError' });
  assert.ok(!index.get(remote));
  await createBackup(create);
  const download = new AbortController();
  await assert.rejects(restoreBackup({
    engine,
    remote,
    destination,
    passphrase: PHRASE,
    signal: download.signal,
    onProgress: ({ bytes }) => { if (bytes > 1024 * 1024) download.abort(); },
  }), { name: 'AbortError' });
  await assertClean(dir, destination);
});
