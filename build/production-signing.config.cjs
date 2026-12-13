'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { build } = require('../package.json');

const result = { ...build, forceCodeSigning: true };

if (process.platform === 'darwin') {
  const identity = process.env.RELEASE_MAC_IDENTITY;
  if (!/^[0-9A-Fa-f]{40}$/.test(identity || '') || !process.env.CSC_KEYCHAIN ||
      !process.env.APPLE_API_KEY || !process.env.APPLE_API_KEY_ID || !process.env.APPLE_API_ISSUER) {
    throw new Error('Production macOS signing and notarization must be configured.');
  }
  const { timestamp, ...mac } = build.mac;
  result.mac = { ...mac, identity, hardenedRuntime: true, notarize: true };
  result.dmg = { ...build.dmg, sign: true };
} else if (process.platform === 'win32') {
  const publisherName = process.env.WINDOWS_SIGNING_PUBLISHER;
  if (!publisherName || !process.env.AZURE_CLIENT_ID || !process.env.AZURE_CLIENT_SECRET ||
      !process.env.AZURE_TENANT_ID) {
    throw new Error('Production Windows Artifact Signing must be configured.');
  }
  result.win = {
    ...build.win,
    signtoolOptions: {
      publisherName,
      signingHashAlgorithms: ['sha256'],
      sign: ({ path: executable }) => {
        execFileSync('pwsh', [
          '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'sign-windows.ps1'),
          '-Artifact', executable,
        ], { stdio: 'inherit' });
      },
    },
  };
} else {
  throw new Error('This signing configuration is only for Windows and macOS.');
}

module.exports = result;
