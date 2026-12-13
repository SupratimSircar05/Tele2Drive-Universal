'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const electron = require('electron');

const flags = process.platform === 'linux' && process.env.TELE2DRIVE_TEST_NO_SANDBOX === '1'
  ? ['--no-sandbox'] : [];

for (const script of ['verify-login-flow.js', 'verify-account-privacy.js', 'verify-update-banner.js', 'verify-mount-ui.js', 'verify-backup-ui.js']) {
  const result = spawnSync(electron, [...flags, path.join(__dirname, script)], {
    stdio: 'inherit',
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
