'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

module.exports = ({ appOutDir, packager, electronPlatformName }) => {
  if (electronPlatformName !== 'darwin') return;
  const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  // Finder metadata in the extracted Electron tree can invalidate Apple code signing.
  execFileSync('/usr/bin/xattr', ['-cr', app], { stdio: 'inherit' });
};
