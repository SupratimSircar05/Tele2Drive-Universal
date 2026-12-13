'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const manifest = require('../package.json');

function findBundles(directory) {
  const bundles = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) bundles.push(...findBundles(file));
    else if (entry.name === 'app.asar') bundles.push(file);
  }
  return bundles;
}

const provided = process.argv.slice(2);
const bundles = provided.length ? provided : findBundles(path.join(__dirname, '..', 'dist'));
assert(bundles.length, 'No packaged app.asar files found');
for (const file of bundles) {
  const entries = asar.listPackage(file).map(entry => entry.replace(/\\/g, '/').replace(/^\//, ''));
  const get = (entry) => asar.extractFile(file, entry).toString('utf8');
  for (const name of [
    'main.js', 'preload.js', 'renderer/app.js', 'renderer/index.html',
    'src/engine.js', 'src/mount.js', 'src/webdav.js', 'node_modules/telegram/package.json',
  ]) {
    assert(entries.includes(name), `${name} is missing from ${file}`);
  }
  assert(!entries.some(entry => /(^|\/)(chave-api\.dat|\.apikey\.txt|config\.json\.bak|chave-local\.bin)$/.test(entry)),
    `Local credentials may be present in ${file}`);
  const metadata = JSON.parse(get('package.json'));
  assert.equal(metadata.name, manifest.name);
  assert.equal(metadata.version, manifest.version);
  assert.match(get('renderer/index.html'), /<html lang="en">/);
  assert.match(get('renderer/index.html'), /Tele2Drive Universal/);
  const notices = path.join(path.dirname(file), 'licenses');
  for (const notice of ['LICENSE', 'LICENCA.txt', 'LICENSE-rclone.txt', 'LICENSE-winfsp.txt']) {
    assert(fs.statSync(path.join(notices, notice)).isFile(), `Missing license ${notice} from ${file}`);
  }
  console.log(`Verified ${file}`);
}
