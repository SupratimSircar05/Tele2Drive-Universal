'use strict';
// Looks for a newer GitHub release and decides whether to tell the user about it.
// No Electron here on purpose: the network call is injectable and the rest is pure, so it can be
// tested in plain node (test/test-atualizacao.js).

const https = require('https');

const REPO = 'SupratimSircar05/Tele2Drive-Universal';
const INTERVALO_MS = 60 * 60 * 1000;        // check at most once an hour
const TIMEOUT_MS = 8000;
const URL_PREFIXO = `https://github.com/${REPO}/releases/tag/`;
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;

function parseVersao(v) {
  const m = String(v ?? '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/i);
  if (!m) return null;
  return { numbers: m.slice(1, 4).map(Number), prerelease: m[4] ? m[4].split('.') : [] };
}

// -1 when a < b, 0 when equal (or either side unparseable), 1 when a > b
function comparar(a, b) {
  const pa = parseVersao(a);
  const pb = parseVersao(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa.numbers[i] !== pb.numbers[i]) return pa.numbers[i] < pb.numbers[i] ? -1 : 1;
  }
  const x = pa.prerelease, y = pb.prerelease;
  if (x.length === 0 || y.length === 0) return Math.sign(y.length - x.length);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const xn = /^\d+$/.test(x[i]), yn = /^\d+$/.test(y[i]);
    if (xn && yn && Number(x[i]) === Number(y[i])) continue;
    if (xn && yn) return Number(x[i]) < Number(y[i]) ? -1 : 1;
    if (xn !== yn) return xn ? -1 : 1;
    return x[i] < y[i] ? -1 : 1;
  }
  return Math.sign(x.length - y.length);
}

// The cache is only good while it is younger than the interval.
function precisaChecar(cache, agora = Date.now(), intervalo = INTERVALO_MS) {
  const t = Number(cache && cache.checadoEm);
  if (!Number.isFinite(t) || t <= 0) return true;
  return agora - t >= intervalo;
}

// What to show the user: null, or { versao, url } for a release newer than the running one.
// A version the user chose to skip stays hidden until something even newer shows up.
function avaliar({ atual, cache, ignorada }) {
  if (!cache || !cache.tag) return null;
  if (comparar(cache.tag, atual) <= 0) return null;
  if (ignorada && comparar(ignorada, cache.tag) >= 0) return null;
  return {
    versao: String(cache.tag).replace(/^v/i, ''),
    url: URL_PREFIXO + cache.tag,
  };
}

function httpJson(url, { timeout = TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'Tele2Drive-Universal-update-check',
        Accept: 'application/vnd.github+json',
      },
      timeout,
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        const error = new Error(`GitHub returned HTTP ${res.statusCode}.`);
        error.statusCode = res.statusCode;
        return reject(error);
      }
      let corpo = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { corpo += c; if (corpo.length > 512 * 1024) req.destroy(new Error('response too large')); });
      res.on('end', () => {
        try { resolve(JSON.parse(corpo)); } catch (e) { reject(new Error('invalid JSON')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// Newest published, non-prerelease release. Returns { tag, url } or throws.
async function buscarRelease({ fetchJson } = {}) {
  const pegar = fetchJson || httpJson;
  let j;
  try { j = await pegar(API_URL); }
  catch (error) { if (error.statusCode === 404) return null; throw error; }
  if (!j || typeof j !== 'object') throw new Error('empty response');
  if (j.draft || j.prerelease) throw new Error('latest release is a draft or prerelease');
  if (!parseVersao(j.tag_name)) throw new Error(`unexpected tag: ${j.tag_name}`);
  const tag = String(j.tag_name).trim();
  return { tag, url: URL_PREFIXO + tag };
}

module.exports = {
  REPO, INTERVALO_MS, API_URL, URL_PREFIXO,
  parseVersao, comparar, precisaChecar, avaliar, httpJson, buscarRelease,
};
