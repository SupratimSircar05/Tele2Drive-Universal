<p align="center"><img src="assets/icon.png" width="96" alt="Tele2Drive Universal icon"></p>

<h1 align="center">Tele2Drive Universal</h1>

Access your Telegram-backed drive on Windows, macOS, and Linux. Mount it in your file manager, connect a WebDAV client, or script transfers with the CLI. The desktop app and CLI use the same storage engine and connect directly to Telegram.

[Project website](https://supratimsircar05.github.io/Tele2Drive-Universal/) · [Download Tele2Drive Universal](https://github.com/SupratimSircar05/Tele2Drive-Universal/releases) · [CLI guide](agent-harness/cli_anything/tele2drive/README.md) · [Port and build notes](PROJECT-NOTES.md)

## Install

### One command

With [uv](https://docs.astral.sh/uv/getting-started/installation/) installed, run the same command in PowerShell, Command Prompt, or your macOS or Linux terminal:

```sh
uv run --no-project https://raw.githubusercontent.com/SupratimSircar05/Tele2Drive-Universal/main/install.py
```

The [installer](install.py) detects x64 or ARM64, checks the release downloads against SHA-256, and sets up the desktop app, CLI, rclone, and the filesystem driver for your platform. Run it as your normal user. The installer requests administrator access only when needed to install a system driver. macOS may also ask you to approve the filesystem extension.

Rerun the same command to repair missing files or update. The installer checks each component and downloads only missing, damaged, or changed packages. It keeps your Telegram login, API keys, encryption keys, drive index, backups, and mount settings in their existing profiles. If you placed a custom profile inside a program folder, the installer protects that folder and reports how to proceed. Close the app and any running CLI commands when prompted so they can finish pending writes.

Open **Tele2Drive Universal** from Start on Windows, your home **Applications** folder on macOS, or your application menu on Linux. Use `cli-anything-tele2drive` in a new terminal on Windows. On macOS and Linux, add `~/.local/bin` to PATH if your shell does not already include it. The installer prints the exact paths to both apps.

Fresh installs prefer the latest stable release and use the latest prerelease when a stable release is unavailable. Rerunning the installer updates forward from the installed version. Stable installations follow the stable channel. Append `--version TAG` to select a specific release, or `--skip-mount-tools` to install the apps for WebDAV access. A custom `--prefix "./Tele2Drive"` keeps the app and rclone in that directory. Add `--with-system-driver` to set up the system driver for a custom prefix.

### Download manually

Each platform has separate **x64** and **arm64** downloads. Choose x64 for Intel or AMD 64-bit, and arm64 for Apple silicon or other 64-bit ARM.

| Platform | Desktop app | Command line |
| --- | --- | --- |
| Windows 10/11 | Run the `GUI…windows…exe` installer or extract the portable GUI ZIP and run the app inside it. | Extract the CLI ZIP and run `cli-anything-tele2drive.exe`. |
| macOS | Open the `GUI…macos…dmg` and drag the app to Applications. | Extract the CLI `tar.gz` and run `./cli-anything-tele2drive`. |
| Linux | Make the GUI AppImage executable and run it, or extract the GUI `tar.gz` and run `tele2drive-universal`. | Extract the CLI `tar.gz` and run `./cli-anything-tele2drive`. |

Keep the standalone CLI executable and its adjacent `backend` folder together. Add the extracted folder to your PATH to run the command from anywhere. The AppImage may need the distribution's AppImage FUSE support. Use the GUI tarball on systems where the AppImage cannot start.

Prerelease packages can be unsigned or ad-hoc signed. Windows or macOS may ask you to allow them before they can start. Stable Windows and macOS packages carry platform signatures. Compare any download's SHA-256 with `SHA256SUMS` on its release page.

## Connect Telegram

1. Sign in at [my.telegram.org](https://my.telegram.org), open **API development tools**, and create an app to obtain your own `api_id` and `api_hash`.
2. In Tele2Drive Universal, enter the app credentials, then sign in with a Telegram QR code or by phone. Complete Telegram's two-step verification if prompted.
3. Open **Drive** to mount it, or copy the local WebDAV address and password to a WebDAV client. The WebDAV username is `tele2drive`. The password changes when the local server restarts.

CLI sign-in and transfers work without a desktop app or filesystem driver:

```text
cli-anything-tele2drive auth configure YOUR_API_ID
cli-anything-tele2drive auth login
cli-anything-tele2drive mkdir /Backups
cli-anything-tele2drive upload ./archive.zip /Backups/archive.zip
cli-anything-tele2drive --json ls /Backups
cli-anything-tele2drive download /Backups/archive.zip ./archive-copy.zip
```

Enter the API hash, CLI profile password, and Telegram verification details at the prompts. Run the CLI without arguments for the interactive shell. See the [CLI guide](agent-harness/cli_anything/tele2drive/README.md) for scripts, dry runs, encryption, and the foreground WebDAV server.

## Mount in your file manager

Run the [one-command installer](#one-command) to set up native mounting. After signing in, open **Drive** and choose a mount target. The app checks the mount tools and offers the same installer command when setup needs attention.

| Platform | Driver configured by the installer | Mount target |
| --- | --- | --- |
| Windows | [WinFsp](https://winfsp.dev/rel/) | Free drive letter, such as `T:` |
| macOS | [macFUSE](https://macfuse.github.io/), using FSKit on macOS 15.4 or later | Empty local folder, such as `~/Tele2Drive Universal` |
| Linux | Your existing FUSE helper, or FUSE3 from your distribution’s package manager, with access to `/dev/fuse` | Empty local folder, such as `~/Tele2Drive Universal` |

On macOS 15.4 or later, enable the macFUSE extensions if macOS prompts you or Tele2Drive reports that an FSKit extension is off. In **System Settings → General → Login Items & Extensions**, scroll to **Extensions**. Select **By Category** and click the information button next to **File System Extensions**. Turn on both **macFUSE** and **macFUSE (local)** and click **Done**. Some macOS versions label the pane **Login Items** or the category **FSKit Modules**. Return to Tele2Drive and click **Mount drive** again.

If the OS requests a restart, restart before retrying the mount. Linux containers need their host to expose `/dev/fuse`. Advanced setups can still select a separate rclone executable with `TELE2DRIVE_RCLONE`.

On the CLI, run `cli-anything-tele2drive mount T:` on Windows or `cli-anything-tele2drive mount "$HOME/Tele2Drive Universal"` on macOS or Linux. Keep it running for the duration of the mount and stop it with Ctrl+C. To use WebDAV without installing a driver, run `cli-anything-tele2drive serve` or use the desktop app's local WebDAV details.

**Filesystem behavior.** Remote paths follow Tele2Drive's case-insensitive naming rules on every platform. Folder and file names still need to be representable by the chosen client or destination filesystem. Local downloads obey the destination's permissions, filename rules, file-size limit, and available space, including when downloading to removable drives or network shares. The mounted volume uses the host's virtual filesystem driver.

## Back up a system

Open **Backups** in the desktop app or use the CLI. **Files** archives a file or folder you select. For a file-level system backup, choose a readable snapshot or filesystem root. **System image** uploads a completed image file or backup-set directory produced by your OS recovery or imaging tool. Both modes encrypt the backup with a separate passphrase before it leaves your computer. Keep that passphrase somewhere you can access after a disk failure.

```text
cli-anything-tele2drive backup files SOURCE /Backups/my-files.t2dbackup
cli-anything-tele2drive backup image IMAGE_OR_BACKUP_SET /Backups/my-system.t2dbackup
cli-anything-tele2drive backup restore /Backups/my-system.t2dbackup NEW_LOCAL_DIRECTORY
```

Restore to a new directory under an existing private parent with enough free space. For file-level backup, copy the recovered files to their intended locations. For a system image, use the matching recovery tool to apply the restored image. Keep the recovery media and a copy of your backup passphrase somewhere other than the system being backed up. If drive encryption was enabled when you uploaded the backup, unlock the drive with its encryption password before entering the backup passphrase.

| Platform | Create and apply a recovery image |
| --- | --- |
| Windows | Create a system image or a `WindowsImageBackup` set with Windows Backup tooling. Apply it with the appropriate Windows recovery environment. [Windows image backup documentation](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/wbadmin-start-backup) |
| macOS | Use Disk Utility or a supported imaging tool for the volume being imaged. Startup-volume recovery on Apple silicon can require macOS Recovery and a separate data restore. [Disk Utility image documentation](https://support.apple.com/guide/disk-utility/create-a-disk-image-dskutl11888/mac) |
| Linux | Create and restore an offline disk image or an imaging tool's backup set. [Clonezilla Live disk-image guide](https://clonezilla.org/show-live-doc-content.php?topic=clonezilla-live/doc/01_Save_disk_image) |

File backups preserve regular file contents and folder structure. They skip symbolic links, special files, other mounted filesystems, and Tele2Drive’s working directories. Use a read-only snapshot for a consistent copy. Use an OS-native image or backup set for boot data, partition tables, permissions, ACLs, and other recovery metadata.

## Storage and profiles

- The app keeps the existing **Tele2Drive** Telegram channel and index format. Sign in with the same Telegram account to restore its index. The desktop app and CLI have separate local profiles and sign in independently.
- The app can import media from conversations you select. It can stream large files in parts, encrypt new uploads, and use an optional disk cache for editing files on a mount. Let pending cached uploads finish before you exit or disconnect.
- Use a private local profile directory. The GUI uses the OS credential store when available. Its fallback encrypts credentials with a random key protected by local file permissions. The CLI encrypts its profile with a password you choose.
- Telegram account, rate, and service limits still apply. Keep an independent copy of files you cannot replace.

## Build or run from source

Use Node.js 22.12 or later. The CLI also requires Python 3.10 or later. CI builds six native desktop and standalone CLI targets. On other architectures with a supported Node.js and Python runtime, the source CLI or universal Python wheel can run the same engine in WebDAV mode. Desktop builds and native mounts depend on Electron and the relevant drivers providing support for that architecture.

```sh
git clone https://github.com/SupratimSircar05/Tele2Drive-Universal.git
cd Tele2Drive-Universal
npm ci
npm start
```

For a CLI-only source installation, use `npm ci --omit=dev`, then install the harness into a Python virtual environment:

```sh
python -m pip install -e ./agent-harness
cli-anything-tele2drive --version
```

Run `npm test` for the storage and WebDAV suite, `npm run test:ui` for the Electron smoke tests, and `npm run dist` for the GUI package on the current platform. See the [build notes](PROJECT-NOTES.md) and [release guide](RELEASING.md) for packaging and signing.

## Credits and license

**Created by Xerife Tech** as [Xerife TeleDisco](https://github.com/XerifeTech-code/xerife-teledisco). The English fork and rebrand are by [dimzfrantic](https://github.com/dimzfrantic/Tele2Drive). The cross-platform port is maintained by [Supratim Sircar](https://github.com/SupratimSircar05).

The app uses [Electron](https://www.electronjs.org/), [Teleproto](https://github.com/sanyok12345/teleproto) and the GramJS project it builds on, and optional [rclone](https://rclone.org/) mounts. The CLI uses the [HKUDS CLI-Anything](https://github.com/HKUDS/CLI-Anything) harness and REPL skin.

See the [English license](LICENSE), the [authoritative Portuguese terms](LICENCA.txt), and the [third-party notices](vendor/). Tele2Drive Universal is an independent project.
