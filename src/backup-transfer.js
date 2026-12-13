'use strict';

const { Readable } = require('node:stream');

function address(engine, remote) {
  if (typeof remote !== 'string' || !remote.startsWith('/') || remote.includes('\\') || /[\u0000-\u001f\u007f]/u.test(remote)) {
    throw new Error('Use an absolute drive path, such as /Backups/system.t2dbackup.');
  }
  const parts = remote.slice(1).split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Choose a file path in the drive without empty or relative path segments.');
  }
  const { url, password } = engine.webdavConnection();
  return {
    url: new URL(parts.map(encodeURIComponent).join('/'), url),
    headers: { Authorization: `Bearer ${password}` },
  };
}

async function checkResponse(response, expected, message) {
  if (expected.includes(response.status)) return;
  await response.body?.cancel().catch(() => {});
  if (response.status === 404) throw new Error('The backup does not exist in the drive.');
  if (response.status === 412) throw new Error('A file already exists at that backup path. Choose another name.');
  throw new Error(`${message} (HTTP ${response.status}).`);
}

async function putBackup(engine, remote, stream, signal) {
  const { url, headers } = address(engine, remote);
  const response = await fetch(url, {
    method: 'PUT',
    headers: { ...headers, 'If-None-Match': '*', 'Content-Type': 'application/octet-stream' },
    body: stream, duplex: 'half', signal, redirect: 'error',
  });
  await checkResponse(response, [201], 'Could not upload the backup');
  await response.arrayBuffer();
}

async function getBackup(engine, remote, signal) {
  const { url, headers } = address(engine, remote);
  const response = await fetch(url, { headers, signal, redirect: 'error' });
  await checkResponse(response, [200], 'Could not download the backup');
  return Readable.fromWeb(response.body);
}

module.exports = { putBackup, getBackup };
