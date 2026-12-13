'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { createBackup, restoreBackup } = require('../src/backup');
const { archiveTree, parseMountPoints } = require('../src/backup-archive');
const { encryptBackup } = require('../src/backup-container');
const { putBackup } = require('../src/backup-transfer');
const { Engine } = require('../src/engine');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');

const PHRASE = 'fixture backup passphrase for independent encryption';

async function fixture(t, { beforePartCommit, storedSize } = {}) {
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
            await beforePartCommit?.();
            const msgId = next++;
            const content = Buffer.concat(chunks);
            telegram.set(msgId, content);
            return { msgId, size: storedSize?.(content.length) ?? content.length };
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
  return { dir, engine, index, server, telegram };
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

test('Unicode passphrases round-trip regardless of composed or decomposed input', async (t) => {
  const { dir, engine } = await fixture(t);
  const source = path.join(dir, 'unicode-passphrase.txt');
  const destination = path.join(dir, 'restored');
  await fs.writeFile(source, 'UTF-8 passphrase normalization fixture');
  const decomposed = 'e\u0301'.repeat(350);
  const composed = decomposed.normalize('NFC');
  assert.ok(Buffer.byteLength(decomposed) > 1024);
  assert.ok(Buffer.byteLength(composed) <= 1024);
  const remote = '/unicode-passphrase.t2dbackup';
  await createBackup({ engine, kind: 'files', source, remote, passphrase: decomposed });
  await restoreBackup({ engine, remote, destination, passphrase: composed });
  assert.deepEqual(await fs.readFile(path.join(destination, path.basename(source))), await fs.readFile(source));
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

test('Linux mountinfo identifies mount roots with escaped filename characters', () => {
  const mountInfo = String.raw`42 1 8:1 / /root rw - ext4 /dev/sda1 rw
54 42 8:1 /private /root/Attached\040Data rw,relatime - ext4 /dev/sda1 rw
55 42 8:1 /private /root/a\011b\012c\134d rw shared:2 - ext4 /dev/sda1 rw`;
  assert.deepEqual(parseMountPoints(mountInfo), new Set(['/root', '/root/Attached Data', '/root/a\tb\nc\\d']));
});

test('file backups skip same-device mount boundaries while image sets refuse them', async (t) => {
  const { dir } = await fixture(t);
  const source = path.join(dir, 'selected');
  const attached = path.join(source, 'attached data');
  await fs.mkdir(attached, { recursive: true });
  await fs.writeFile(path.join(source, 'expected.txt'), 'expected file');
  await fs.writeFile(path.join(attached, 'unrelated.txt'), 'unrelated private file');
  const location = await fs.realpath(source);
  const mount = await fs.realpath(attached);
  const info = await fs.lstat(location);
  assert.equal((await fs.lstat(mount)).dev, info.dev);
  const stats = { files: 0, directories: 0, skipped: 0 };
  const options = { location, info, rootName: 'selected', excluded: [], mountPoints: new Set([location, mount]) };
  const chunks = [];
  for await (const chunk of archiveTree({ ...options, kind: 'files', stats })) chunks.push(chunk);
  const archive = Buffer.concat(chunks);
  assert.ok(archive.includes(Buffer.from('expected file')));
  assert.ok(!archive.includes(Buffer.from('unrelated private file')));
  assert.deepEqual(stats, { files: 1, directories: 1, skipped: 1 });
  await assert.rejects(async () => {
    for await (const _ of archiveTree({ ...options, kind: 'image', stats: { files: 0, directories: 0, skipped: 0 } })) {
      // Drain so traversal can reach the mocked mountpoint.
    }
  }, /filesystem boundary/);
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

test('cancelling while the final backup part is being published removes the part and leaves no backup', async (t) => {
  const finalizing = Promise.withResolvers();
  const releasePart = Promise.withResolvers();
  const responseClosed = Promise.withResolvers();
  const { dir, engine, index, server, telegram } = await fixture(t, {
    beforePartCommit() {
      finalizing.resolve();
      return releasePart.promise;
    },
  });
  server.server.on('request', (request, response) => {
    if (request.method === 'PUT') response.once('close', responseClosed.resolve);
  });
  const source = path.join(dir, 'cancel-final-part.txt');
  await fs.writeFile(source, 'a backup awaiting its last Telegram acknowledgement');
  const abort = new AbortController();
  const remote = '/cancel-final-part.t2dbackup';
  const transfer = createBackup({ engine, kind: 'files', source, remote, passphrase: PHRASE, signal: abort.signal });
  try {
    await Promise.race([finalizing.promise, delay(5000, null, { ref: false }).then(() => assert.fail('Upload did not reach the final part'))]);
    abort.abort();
    await assert.rejects(transfer, { name: 'AbortError' });
    await Promise.race([responseClosed.promise, delay(5000, null, { ref: false }).then(() => assert.fail('Upload connection did not close'))]);
  } finally {
    releasePart.resolve();
  }
  for (let attempt = 0; server.active.size > 0 && attempt < 100; attempt++) await delay(10);
  assert.equal(server.active.size, 0);
  assert.equal(index.get(remote), null);
  assert.equal(telegram.size, 0);
});

test('an inconsistent remote acknowledgement cannot publish a truncated backup', async (t) => {
  const { dir, engine, index, telegram } = await fixture(t, { storedSize: size => size - 1 });
  const source = path.join(dir, 'size-check.txt');
  await fs.writeFile(source, 'an encrypted stream without an HTTP Content-Length');
  const remote = '/size-check.t2dbackup';
  await assert.rejects(createBackup({ engine, kind: 'files', source, remote, passphrase: PHRASE }), /could not upload/i);
  assert.equal(index.get(remote), null);
  assert.equal(telegram.size, 0);
});

async function checkpointFixture(t, { config = {}, backgroundTimers = false } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tele2drive-checkpoint-test-'));
  const configs = [];
  const engine = new Engine({
    dataDir: dir, config, backgroundTimers, saveConfig: value => configs.push(structuredClone(value)),
  });
  engine._emit = () => {};
  const uploads = [];
  const deletes = [];
  engine.tg = {
    peer: {},
    async findLatestIndex() { return null; },
    async backupIndex(index) { uploads.push(index); return 100 + uploads.length; },
    async deleteMessages(ids) { deletes.push(...ids); },
  };
  t.after(async () => {
    engine._cancelBackupTimer();
    engine.index.saveNow();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { engine, configs, uploads, deletes };
}

function indexFile(path, msgId) {
  return { path, type: 'file', size: 2, parts: [{ msgId, size: 2 }], mtime: 100 };
}

test('a failed remote index lookup preserves local changes and merges a legacy snapshot on retry', async (t) => {
  const { engine, configs, uploads, deletes } = await checkpointFixture(t, {
    config: { lastBackupMsgId: 41 }, backgroundTimers: true,
  });
  engine.index.putFile('/local.t2dbackup', indexFile('/local.t2dbackup', 11));
  engine.tg.findLatestIndex = async () => { throw new Error('Temporary remote-index transport failure'); };
  await assert.rejects(engine.checkpointIndex(), /transport failure/);
  assert.equal(uploads.length, 0);
  assert.equal(deletes.length, 0);
  assert.equal(configs.at(-1).lastBackupMsgId, 41);
  assert.equal(configs.at(-1).indexBackupPending, true);
  assert.ok(engine._backupTimer);
  const localIndex = JSON.parse(await fs.readFile(engine.index.file, 'utf8'));
  assert.ok(localIndex.nodes.some(({ path }) => path === '/local.t2dbackup'));

  engine.tg.findLatestIndex = async () => ({
    msgId: 42, data: { rev: 1, nodes: [indexFile('/other-client.t2dbackup', 12)], meta: {} },
  });
  await engine.checkpointIndex();
  assert.deepEqual(uploads[0].nodes.filter(({ type }) => type === 'file').map(({ path }) => path).sort(), [
    '/local.t2dbackup', '/other-client.t2dbackup',
  ]);
  assert.deepEqual(deletes, [42]);
  assert.equal(configs.at(-1).indexBackupPending, undefined);
  assert.equal(engine._backupTimer, null);
});

test('an empty new channel can receive its first index, while missing or stale known indices cannot be replaced', async (t) => {
  const { engine, uploads, deletes } = await checkpointFixture(t, { config: { lastBackupMsgId: 41 } });
  for (const remote of [null, { msgId: 40, igual: true }]) {
    engine.tg.findLatestIndex = async () => remote;
    await assert.rejects(engine.checkpointIndex(), /previously saved Telegram drive index/);
  }
  engine.tg.findLatestIndex = async () => ({ msgId: 42, data: { rev: 2, nodes: [null] } });
  await assert.rejects(engine.checkpointIndex(), /drive index is invalid/);
  assert.deepEqual(uploads, []);
  assert.deepEqual(deletes, []);
  assert.equal(engine.config.lastBackupMsgId, 41);

  const fresh = await checkpointFixture(t);
  fresh.engine.index.putFile('/first.t2dbackup', indexFile('/first.t2dbackup', 11));
  await fresh.engine.checkpointIndex();
  assert.equal(fresh.uploads.length, 1);
  assert.equal(fresh.engine.config.lastBackupMsgId, 101);
  assert.deepEqual(fresh.deletes, []);
});

test('a saved pending index is scheduled again on sign-in', async (t) => {
  const { engine, configs } = await checkpointFixture(t, { config: { lastBackupMsgId: 41 } });
  engine.index.putFile('/pending.t2dbackup', indexFile('/pending.t2dbackup', 12));
  engine.tg.findLatestIndex = async () => { throw new Error('Remote temporarily unavailable'); };
  await assert.rejects(engine.checkpointIndex(), /temporarily unavailable/);
  assert.equal(engine._backupTimer, null);

  const restarted = (await checkpointFixture(t, { config: configs.at(-1), backgroundTimers: true })).engine;
  await fs.copyFile(engine.index.file, restarted.index.file);
  Object.assign(restarted.tg, {
    sessionString: () => 'fixture session',
    async me() { return { name: 'Offline test user' }; },
    async ensureChannel() { return { id: '41', hash: '1', title: 'Offline test channel' }; },
    async findLatestIndex() { return { msgId: 41, igual: true }; },
  });
  restarted.startServer = async () => {};
  restarted._iniciarTimers = () => {};
  await restarted._afterLogin();
  assert.ok(restarted._backupTimer);
  assert.ok(restarted.index.get('/pending.t2dbackup'));
});

test('a malformed remote tree cannot replace any part of the current drive index', async (t) => {
  const { engine, uploads } = await checkpointFixture(t, { config: { lastBackupMsgId: 41 } });
  engine.index.putFile('/original-local-backup.t2dbackup', indexFile('/original-local-backup.t2dbackup', 11));
  const liveNodes = engine.index.nodes;
  const liveChildren = engine.index.children;
  engine.tg.findLatestIndex = async () => ({
    msgId: 42, data: { rev: 1, nodes: [indexFile('/parent-file', 12), indexFile('/parent-file/child', 13)] },
  });
  await assert.rejects(engine.checkpointIndex());
  assert.equal(engine.index.nodes, liveNodes);
  assert.equal(engine.index.children, liveChildren);
  assert.ok(engine.index.get('/original-local-backup.t2dbackup'));
  assert.equal(engine.index.get('/parent-file'), null);
  assert.equal(engine.config.lastBackupMsgId, 41);
  assert.deepEqual(uploads, []);
});

test('the merge base remains the uploaded snapshot when the active index changes in flight', async (t) => {
  const { engine } = await checkpointFixture(t);
  const sending = Promise.withResolvers();
  const finish = Promise.withResolvers();
  engine.tg.backupIndex = async () => { sending.resolve(); return finish.promise; };
  engine.index.mkdir('/original');
  const checkpoint = engine.checkpointIndex();
  await sending.promise;
  engine.index.move('/original', '/renamed');
  finish.resolve(50);
  await checkpoint;
  const base = engine._lerBase();
  assert.ok(base.nodes.some(({ path }) => path === '/original'));
  assert.ok(!base.nodes.some(({ path }) => path === '/renamed'));
  assert.equal(base.meta.tombstones, undefined);
  assert.ok(engine.index.get('/renamed'));
  assert.equal(engine.config.indexBackupPending, true);
});
