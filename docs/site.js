'use strict';

const repo = 'https://github.com/SupratimSircar05/Tele2Drive-Universal';
const panel = document.querySelector('.download-panel');
const releases = `${repo}/releases`;
const version = panel.dataset.release;
const platforms = {
  windows: { label: 'Windows', app: 'exe', cli: 'zip', details: 'EXE setup and a ZIP CLI archive.' },
  macos: { label: 'macOS', app: 'dmg', cli: 'tar.gz', details: 'DMG desktop app and a tar.gz CLI archive.' },
  linux: { label: 'Linux', app: 'tar.gz', cli: 'tar.gz', details: 'Desktop and CLI tar.gz archives. The release also includes an AppImage.' },
};

const platform = document.querySelector('#platform');
const arch = document.querySelector('#arch');
const platformHint = (navigator.userAgentData?.platform || navigator.platform || '').toLowerCase();
if (platformHint.includes('mac')) {
  platform.value = 'macos';
  if (platformHint.includes('arm')) arch.value = 'arm64';
} else if (platformHint.includes('linux')) {
  platform.value = 'linux';
  if (/arm|aarch/.test(platformHint)) arch.value = 'arm64';
} else if (/arm|aarch/.test(platformHint)) {
  arch.value = 'arm64';
}

function updateDownloads() {
  const selected = platforms[platform.value];
  const key = `${version}-${platform.value}-${arch.value}`;
  const base = `${releases}/download/${version}/Tele2Drive-Universal`;
  document.querySelector('#app-download').href = `${base}-GUI-${key}.${selected.app}`;
  document.querySelector('#cli-download').href = `${base}-CLI-${key}.${selected.cli}`;
  document.querySelector('#download-details').textContent =
    `${selected.label} ${arch.value} · ${version} · ${selected.details}`;
}

platform.addEventListener('change', updateDownloads);
arch.addEventListener('change', updateDownloads);
document.querySelector('#release-link').href = `${releases}/tag/${version}`;
updateDownloads();
document.querySelector('.pickers').hidden = false;

const copy = document.querySelector('#copy-install');
const status = document.querySelector('#copy-status');
if (navigator.clipboard?.writeText) {
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(document.querySelector('#install-command').textContent);
      status.textContent = 'Command copied.';
    } catch {
      status.textContent = 'Select and copy the command above.';
    }
  });
}
