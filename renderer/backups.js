const runningPhases = new Set(['preparing', 'uploading', 'downloading', 'cancelling', 'checkpoint']);
const cancellablePhases = new Set(['preparing', 'uploading', 'downloading']);

export function setupBackups(api, formatBytes, onBusyChange) {
  const el = (id) => document.getElementById(id);
  const mode = el('backupMode');
  const passphrase = el('backupPassphrase');
  const confirmation = el('backupConfirmPassphrase');
  let source = null;
  let parent = null;
  let state = null;
  let selectionPending = false;
  let submitting = false;
  let loggedIn = false;

  function showError(message) {
    const box = el('backupError');
    box.textContent = message || '';
    box.classList.toggle('oculto', !message);
  }

  function renderMode() {
    const restoring = mode.value === 'restore';
    const image = mode.value === 'image';
    el('backupSourceFields').classList.toggle('oculto', restoring);
    el('backupRestoreFields').classList.toggle('oculto', !restoring);
    el('backupConfirmationRow').classList.toggle('oculto', restoring);
    confirmation.required = !restoring;
    confirmation.disabled = restoring;
    el('backupDestinationName').required = restoring;
    el('backupRemoteLabel').textContent = restoring ? 'Telegram drive path to restore' : 'Save to Telegram drive path';
    el('backupSubmit').textContent = restoring ? 'Restore to new folder' : 'Create encrypted backup';
    el('backupSourceHint').textContent = image
      ? 'Create a system image or backup set with your OS recovery tool, then choose its image file or backup folder.'
      : 'Choose one file or folder. Folder backups skip symlinks, special entries, and other mounted filesystems.';
    el('backupPassphraseHint').textContent = restoring ? 'Enter the passphrase used to create the backup.'
      : 'Use a separate passphrase of at least 12 characters. Keep it somewhere safe so you can restore later.';
    el('backupSource').textContent = source || 'No source selected';
    el('backupDestination').textContent = parent || 'No parent folder selected';
  }

  function running() { return runningPhases.has(state?.phase); }

  function report(next) {
    const last = state;
    state = next || null;
    const phase = state?.phase;
    const active = running();
    if (active !== runningPhases.has(last?.phase)) onBusyChange();
    if (active && state.operation !== mode.value) { mode.value = state.operation; renderMode(); }
    el('backupFields').disabled = active || selectionPending;
    el('backupStatus').classList.toggle('oculto', !phase);
    el('backupProgress').classList.toggle('oculto', !active);
    el('backupCancel').classList.toggle('oculto', !cancellablePhases.has(phase));
    el('backupRetryIndex').classList.toggle('oculto', phase !== 'index-pending');

    const restoring = state?.operation === 'restore';
    const messages = {
      preparing: restoring ? 'Preparing the restore…' : 'Preparing and encrypting the backup…',
      uploading: 'Uploading encrypted backup…',
      downloading: 'Downloading encrypted backup…',
      cancelling: 'Cancelling transfer…',
      checkpoint: 'Upload complete. Saving the drive index to Telegram…',
      'index-pending': 'Upload complete. The drive index still needs to be saved to Telegram. Retry before signing out.',
      cancelled: 'Transfer cancelled.',
      error: restoring ? 'Restore failed.' : 'Backup failed.',
      done: restoring ? `Restored to ${state?.destination || 'the new folder'}.`
        : `Backup saved to ${state?.remote || 'the Telegram drive'}.`,
    };
    const text = messages[phase] || '';
    if (el('backupStatusText').textContent !== text) el('backupStatusText').textContent = text;
    const bytes = state?.bytes ? formatBytes(state.bytes) : '';
    const skipped = state?.skipped ? ` · ${state.skipped.toLocaleString()} ${state.skipped === 1 ? 'entry' : 'entries'} skipped` : '';
    const count = typeof state?.files === 'number' ? ` · ${state.files.toLocaleString()} ${state.files === 1 ? 'file' : 'files'}` : '';
    el('backupProgressBytes').textContent = bytes ? `${bytes}${count}${skipped}` : '';
    if (phase === 'error' && (last?.phase !== 'error' || last.error !== state.error)) showError(state.error);
  }

  function setSession(signedIn, next) {
    if (loggedIn && !signedIn) {
      source = null;
      parent = null;
      el('backupForm').reset();
      showError('');
      renderMode();
    }
    loggedIn = signedIn;
    if (next !== undefined && (!submitting || runningPhases.has(next?.phase))) report(next);
  }

  async function choose(kind) {
    if (running() || selectionPending) return;
    showError('');
    selectionPending = true;
    report(state);
    try {
      const reply = await api.chooseBackupPath(kind);
      if (!reply.ok) { showError(reply.error); return; }
      if (reply.data) {
        if (kind === 'destination') parent = reply.data;
        else source = reply.data;
      }
      renderMode();
    } catch { showError('Could not open the file chooser.'); }
    finally { selectionPending = false; report(state); }
  }

  mode.onchange = () => {
    source = null;
    passphrase.value = '';
    confirmation.value = '';
    submitting = true;
    showError('');
    renderMode();
  };
  el('backupChooseFile').onclick = () => choose('file');
  el('backupChooseFolder').onclick = () => choose('folder');
  el('backupChooseDestination').onclick = () => choose('destination');
  el('backupForm').onsubmit = async (event) => {
    event.preventDefault();
    if (running() || selectionPending) return;
    showError('');
    const operation = mode.value;
    const restoring = operation === 'restore';
    const remote = el('backupRemote').value.trim();
    const secret = passphrase.value;
    const normalized = secret.normalize('NFC');
    if (restoring ? !parent : !source) { showError(restoring ? 'Choose an existing parent folder.' : 'Choose a file or folder to back up.'); return; }
    if (!remote.startsWith('/')) { showError('Enter a Telegram drive path beginning with /.'); return; }
    if ([...normalized].length < 12 || new TextEncoder().encode(normalized).length > 1024) {
      passphrase.focus();
      showError('Enter a passphrase of at least 12 characters and no more than 1,024 UTF-8 bytes.');
      return;
    }
    if (!restoring && normalized !== confirmation.value.normalize('NFC')) {
      confirmation.focus();
      showError('The passphrases do not match.');
      return;
    }
    const target = restoring ? { destinationParent: parent, destinationName: el('backupDestinationName').value } : { source };
    passphrase.value = '';
    confirmation.value = '';
    report({ operation, phase: 'preparing' });
    try {
      const response = await api.runBackup({ operation, remote, passphrase: secret, ...target });
      report(response.ok ? response.data : { operation, phase: 'error', error: response.error });
    } catch { report({ operation, phase: 'error', error: 'Could not reach the backup service.' }); }
    finally { submitting = false; }
  };

  el('backupCancel').onclick = async () => {
    if (!cancellablePhases.has(state?.phase)) return;
    el('backupCancel').disabled = true;
    try {
      const response = await api.cancelBackup();
      if (!response.ok) showError(response.error);
    } catch { showError('Could not cancel the transfer.'); }
    finally { el('backupCancel').disabled = false; }
  };

  el('backupRetryIndex').onclick = async () => {
    if (state?.phase !== 'index-pending') return;
    const previous = state;
    report({ ...state, phase: 'checkpoint' });
    try {
      const response = await api.retryBackupIndex();
      report(response.ok ? response.data : previous);
      if (!response.ok) showError(response.error);
    } catch { report(previous); showError('Could not retry saving the drive index.'); }
  };

  renderMode();
  return { report, running, setSession };
}
