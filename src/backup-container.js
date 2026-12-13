'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');

// v1 header: magic, kind byte, 16-byte scrypt salt, 8-byte nonce prefix.
// Each record: big-endian length, ciphertext, 16-byte GCM tag. A verified
// zero-length record followed by EOF is required. The header, sequence
// number and length are associated data on every record.
const MAGIC = Buffer.from('T2DBACK1');
const HEADER_SIZE = 33;
const TAG_SIZE = 16;
const CHUNK_SIZE = 1024 * 1024;
const KINDS = ['files', 'image'];
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };
const derive = promisify(crypto.scrypt);

function checkedPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || Buffer.byteLength(passphrase, 'utf8') > 1024) {
    throw new Error('Enter a backup passphrase of 12 or more characters and at most 1024 UTF-8 bytes.');
  }
  const value = passphrase.normalize('NFC');
  if ([...value].length < 12 || Buffer.byteLength(value, 'utf8') > 1024) {
    throw new Error('Enter a backup passphrase of 12 or more characters and at most 1024 UTF-8 bytes.');
  }
  return value;
}

class ByteReader {
  constructor(source, onBytes) {
    this.iterator = source[Symbol.asyncIterator]();
    this.pending = Buffer.alloc(0);
    this.onBytes = onBytes;
  }

  async fill() {
    while (this.pending.length === 0) {
      const next = await this.iterator.next();
      if (next.done) return false;
      this.pending = next.value;
      this.onBytes?.(this.pending.length);
    }
    return true;
  }

  async *pieces(size) {
    let remaining = size;
    while (remaining > 0) {
      if (!await this.fill()) throw new Error('The backup is incomplete or truncated.');
      const part = this.pending.subarray(0, remaining);
      this.pending = this.pending.subarray(part.length);
      remaining -= part.length;
      yield part;
    }
  }

  async read(size) {
    const result = Buffer.alloc(size);
    let offset = 0;
    for await (const part of this.pieces(size)) {
      part.copy(result, offset);
      offset += part.length;
    }
    return result;
  }
}

function recordParameters(header, index, length) {
  if (index > 0xffffffff) throw new Error('The backup exceeds the supported container size.');
  const nonce = Buffer.alloc(12);
  header.copy(nonce, 0, 25);
  nonce.writeUInt32BE(index, 8);
  const prefix = Buffer.alloc(8);
  prefix.writeUInt32BE(index);
  prefix.writeUInt32BE(length, 4);
  return { nonce, prefix, aad: Buffer.concat([header, prefix]) };
}

function seal(header, key, index, plaintext) {
  const { nonce, prefix, aad } = recordParameters(header, index, plaintext.length);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_SIZE });
  cipher.setAAD(aad);
  return Buffer.concat([prefix.subarray(4), cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

async function* encryptBackup(source, kind, passphrase, signal) {
  signal?.throwIfAborted();
  const kindId = KINDS.indexOf(kind);
  if (kindId < 0) throw new Error('Choose a file backup or native image backup.');
  const header = Buffer.concat([MAGIC, Buffer.from([kindId]), crypto.randomBytes(24)]);
  const key = await derive(passphrase, header.subarray(9, 25), 32, SCRYPT);
  const page = Buffer.alloc(CHUNK_SIZE);
  let index = 0;
  let used = 0;
  try {
    signal?.throwIfAborted();
    yield header;
    for await (const chunk of source) {
      let offset = 0;
      while (offset < chunk.length) {
        signal?.throwIfAborted();
        const length = Math.min(CHUNK_SIZE - used, chunk.length - offset);
        chunk.copy(page, used, offset, offset + length);
        used += length;
        offset += length;
        if (used === CHUNK_SIZE) {
          yield seal(header, key, index++, page);
          used = 0;
        }
      }
    }
    signal?.throwIfAborted();
    if (used) yield seal(header, key, index++, page.subarray(0, used));
    yield seal(header, key, index, Buffer.alloc(0));
  } finally {
    page.fill(0);
    key.fill(0);
  }
}

async function readHeader(reader) {
  const header = await reader.read(HEADER_SIZE);
  const kind = KINDS[header[8]];
  if (!header.subarray(0, 8).equals(MAGIC) || !kind) {
    throw new Error('This file is not a supported Tele2Drive backup.');
  }
  return { header, kind };
}

async function* decryptBackup(reader, header, passphrase, signal) {
  signal?.throwIfAborted();
  const key = await derive(passphrase, header.subarray(9, 25), 32, SCRYPT);
  try {
    for (let index = 0; ; index++) {
      signal?.throwIfAborted();
      const length = (await reader.read(4)).readUInt32BE();
      if (length > CHUNK_SIZE) throw new Error('The backup contains an invalid encrypted record.');
      const ciphertext = await reader.read(length);
      const tag = await reader.read(TAG_SIZE);
      const { nonce, aad } = recordParameters(header, index, length);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_SIZE });
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      let plaintext;
      try {
        plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      } catch {
        throw new Error('The backup passphrase is incorrect or the backup was modified.');
      }
      if (length === 0) {
        if (await reader.fill()) throw new Error('Unexpected data after the end of the backup.');
        return;
      }
      yield plaintext;
    }
  } finally {
    key.fill(0);
  }
}

module.exports = { ByteReader, checkedPassphrase, decryptBackup, encryptBackup, readHeader };
