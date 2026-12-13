'use strict';

// Private newline-delimited JSON protocol for the CLI-Anything frontend.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { Console } = require('node:console');
const { Writable } = require('node:stream');

// Telegram's library logs to the global console, including during sign-in.
// Keep the protocol stream private and keep account information out of logs.
const discard = new Writable({ write(_data, _encoding, done) { done(); } });
global.console = new Console({ stdout: discard, stderr: discard });
const { Engine } = require('./engine');

const AAD = Buffer.from('tele2drive-universal-cli:profile:v1');
const STATUS = {
  desconectado: 'disconnected',
  reconectando: 'reconnecting',
  'aguardando-qr': 'waiting-for-qr',
  'aguardando-codigo': 'waiting-for-code',
  'aguardando-senha': 'waiting-for-password',
  conectado: 'connected',
  montado: 'mounted',
};

function openProfile(directory, password) {
  if (!path.isAbsolute(directory) || typeof password !== 'string' || !password) {
    throw new Error('An absolute profile directory and profile password are required.');
  }
  const file = path.join(directory, 'profile.json');
  let stored;
  try {
    stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (stored.version !== 1) throw new Error('Unsupported profile version.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const salt = stored ? Buffer.from(stored.salt, 'base64') : crypto.randomBytes(16);
  if (salt.length !== 16) throw new Error('Invalid profile salt.');
  const key = crypto.scryptSync(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  let config = {};
  if (stored) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(stored.nonce, 'base64'));
      decipher.setAAD(AAD);
      decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
      config = JSON.parse(Buffer.concat([decipher.update(Buffer.from(stored.data, 'base64')), decipher.final()]));
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid config.');
    } catch {
      throw new Error('Could not unlock the CLI profile. Check the password or restore the profile from a backup.');
    }
  }
  return {
    config,
    save(value) {
      const nonce = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(AAD);
      const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
      const envelope = { version: 1, salt, nonce, tag: cipher.getAuthTag(), data };
      for (const field of ['salt', 'nonce', 'tag', 'data']) envelope[field] = envelope[field].toString('base64');
      const temporary = path.join(directory, '.profile-' + crypto.randomUUID());
      try {
        const fd = fs.openSync(temporary, 'wx', 0o600);
        try {
          fs.writeFileSync(fd, JSON.stringify(envelope));
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        fs.renameSync(temporary, file);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
    },
    clear() { key.fill(0); },
  };
}

let engine;
let profile;
const secrets = new Set();
const cancellation = new AbortController();

function hideSecrets(error) {
  let message = String(error.errorMessage || error.message || 'Backend error.');
  for (const secret of secrets) if (secret.length >= 4) message = message.split(secret).join('[redacted]');
  return message.replace(/[\r\n]+/g, ' ').slice(0, 500);
}

function snapshot() {
  const state = engine.state();
  return {
    status: STATUS[state.status] || state.status,
    apiId: state.apiKey?.apiId || null,
    savedLogin: Boolean(engine.config.session),
    channel: state.channel,
    mounted: state.mounted,
    stats: state.stats,
    cacheMode: state.modoEnvio === 'cache' ? 'disk' : 'direct',
    cacheSizeGB: state.cacheSizeGB,
    encryption: state.cifra,
    sync: { selected: state.sync.marcadas, lastRun: state.sync.ultimo },
  };
}

async function loginSaved() {
  if (!engine.config.session) throw new Error('Run auth login to save a Telegram session first.');
  if (!await engine.resume({ retry: false })) {
    throw new Error('Telegram sign-in could not be restored. Check connectivity or run auth login again if the session expired.');
  }
  if (engine.token) secrets.add(engine.token);
}

async function shutdown() {
  if (!engine) return;
  // A configuration-only command has not loaded an index. Preserve any existing index.
  if (engine.tg) {
    engine.cancelQr();
    if (engine.status === 'reconectando') engine.pararReconexao();
    try {
      if (engine.server) await engine.shutdown();
    } finally { await engine.tg.disconnect(); }
  }
  profile.clear();
  engine = null;
}

function reportBackupProgress(enabled) {
  if (!enabled) return undefined;
  let last = 0;
  return ({ phase, bytes }) => {
    const now = Date.now();
    if (now - last < 1000 || !Number.isSafeInteger(bytes) || bytes < 0) return;
    if (phase !== 'uploading' && phase !== 'downloading') return;
    last = now;
    process.stdout.write(JSON.stringify({ event: 'progress', data: { phase, bytes } }) + '\n');
  };
}

async function dispatch(request) {
  const { op, ...args } = request;
  for (const value of [args.password, args.apiHash, args.code, args.phone, args.passphrase]) {
    if (typeof value === 'string' && value) secrets.add(value);
  }
  if (op === 'init') {
    if (engine) throw new Error('Backend already initialized.');
    profile = openProfile(args.directory, args.password);
    for (const value of [profile.config.apiHash, profile.config.session, profile.config.chaveCifra]) {
      if (typeof value === 'string' && value) secrets.add(value);
    }
    engine = new Engine({
      dataDir: args.directory,
      config: profile.config,
      saveConfig: (value) => profile.save(value),
      backgroundTimers: Boolean(args.background),
    });
    return snapshot();
  }
  if (!engine) throw new Error('Backend not initialized.');
  switch (op) {
    case 'status': return snapshot();
    case 'configure': {
      if (engine.config.session) throw new Error('Log out before changing the Telegram API credentials.');
      await engine.setApiKey(args.apiId, args.apiHash);
      return snapshot();
    }
    case 'connect':
      await loginSaved();
      return snapshot();
    case 'connection': {
      if (!engine.server) throw new Error('WebDAV is unavailable. Sign in first.');
      const connection = engine.webdavConnection();
      secrets.add(connection.password);
      return connection;
    }
    case 'send-code':
      if (engine.config.session) throw new Error('A Telegram session already exists. Use auth status or auth logout.');
      return engine.sendCode(args.phone);
    case 'sign-in': {
      const outcome = await engine.signIn(args.code);
      return { needPassword: Boolean(outcome.needPassword) };
    }
    case 'two-factor':
      await engine.checkPassword(args.password);
      return snapshot();
    case 'logout':
      await loginSaved();
      await engine.logout();
      return snapshot();
    case 'mount':
      await engine.mount(args.target);
      return snapshot();
    case 'backup-create': {
      const { createBackup } = require('./backup');
      const result = await createBackup({
        engine,
        kind: args.kind,
        source: args.source,
        remote: args.remote,
        passphrase: args.passphrase,
        signal: cancellation.signal,
        onProgress: reportBackupProgress(args.progress),
      });
      try {
        await engine.checkpointIndex();
      } catch {
        throw new Error('The encrypted backup was uploaded, but its drive index was not confirmed in Telegram. Use sync backup with this CLI profile to retry the index checkpoint.');
      }
      return result;
    }
    case 'backup-restore': {
      const { restoreBackup } = require('./backup');
      return restoreBackup({
        engine,
        remote: args.remote,
        destination: args.destination,
        passphrase: args.passphrase,
        signal: cancellation.signal,
        onProgress: reportBackupProgress(args.progress),
      });
    }
    case 'backup': {
      try {
        await engine.checkpointIndex();
      } catch {
        throw new Error('The drive index was not confirmed in Telegram. Run sync backup with this CLI profile to retry.');
      }
      return snapshot();
    }
    case 'conversations':
      return (await engine.listarConversas()).map(({ key, title, on }) => ({ key, title, selected: on }));
    case 'select': {
      const conversations = await engine.listarConversas();
      const chosen = conversations.find((conversation) => conversation.key === args.key);
      if (!chosen) throw new Error('Unknown conversation key. Run sync conversations first.');
      engine.salvarSync({ conversas: [{ ...chosen, on: Boolean(args.selected) }] });
      return { key: chosen.key, title: chosen.title, selected: Boolean(args.selected) };
    }
    case 'sync': return { imported: await engine.sincronizar() };
    case 'cache':
      engine.setOpcoesCache({ modoEnvio: args.mode === 'disk' ? 'cache' : 'direto' });
      if (args.size !== null) engine.setCacheSize(args.size);
      return snapshot();
    case 'encrypt':
      if (args.mode === 'on') await engine.ligarCifra(args.password);
      else if (args.mode === 'off') engine.desligarCifra();
      else engine.desbloquearCifra(args.password);
      return snapshot();
    default: throw new Error('Unsupported backend operation.');
  }
}

async function main() {
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  let pending = Promise.resolve();
  let closing = false;
  const closed = new Promise(resolve => input.once('close', () => {
    closing = true;
    cancellation.abort();
    resolve();
  }));
  input.once('error', () => input.close());
  process.stdout.once('error', () => input.close());
  const send = response => process.stdout.write(JSON.stringify(response) + '\n');

  // Keep reading control frames while a backup operation is using the engine.
  input.on('line', line => {
    if (closing) return;
    let request;
    try {
      request = JSON.parse(line);
    } catch (error) {
      pending = pending.then(() => send({ ok: false, error: hideSecrets(error) }));
      return;
    }
    if (request?.op === 'shutdown') {
      input.close();
      return;
    }
    pending = pending.then(async () => {
      try {
        send({ ok: true, data: await dispatch(request) });
      } catch (error) {
        send({ ok: false, error: hideSecrets(error) });
      }
    });
  });

  await closed;
  await pending;
  await shutdown();
  await new Promise((resolve, reject) => {
    process.stdout.write('', error => error ? reject(error) : resolve());
  });
}

main().then(() => process.exit(0), () => process.exit(1));
