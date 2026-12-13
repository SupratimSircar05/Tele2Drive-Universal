# Tele2Drive Universal CLI

Use the command line to browse and transfer files, manage a Telegram login, or run the same drive engine used by the GUI. The standalone CLI is available for Windows, macOS, and Linux.

## Install

Download the matching CLI archive from [GitHub Releases](https://github.com/SupratimSircar05/Tele2Drive-Universal/releases). Extract the archive and run `cli-anything-tele2drive` (`.exe` on Windows). Keep the adjacent `backend` directory with the executable. To use the command from anywhere, put the extracted directory on your PATH.

For a source or wheel install, use Python 3.10+ and Node.js 22+. Run `npm ci --omit=dev` in the repository root, and install the wheel or use:

```sh
python -m pip install ./agent-harness
```

Point `TELE2DRIVE_BACKEND` at the source checkout when using a wheel. The installed package also provides the shorter `tele2drive` alias. An editable install automatically discovers the backend in the checkout.

## Sign in

Create your own Telegram API credentials at [my.telegram.org](https://my.telegram.org) under **API development tools**. Then run:

```text
cli-anything-tele2drive auth configure 123456
cli-anything-tele2drive auth login
cli-anything-tele2drive --json auth status
```

Enter your real API ID in place of `123456`. Enter the API hash, a new CLI profile password, and Telegram verification through the prompts. The profile password protects the saved login and may be supplied to an automation process as `T2D_PROFILE_PASSWORD`. Use a private secret store for that value. A noninteractive provisioning process can supply the API hash as `T2D_API_HASH`. The desktop GUI maintains its own local profile.

Use `auth logout` to clear the CLI's saved login. Telegram **Settings → Devices** lets you check and end sessions from another device.

## Files and directories

Remote paths always use an initial slash and forward slashes. Quote paths with spaces.

```text
cli-anything-tele2drive mkdir /Backups
cli-anything-tele2drive upload "./archive.zip" /Backups/archive.zip
cli-anything-tele2drive --json ls /Backups
cli-anything-tele2drive download /Backups/archive.zip "./archive-copy.zip"
```

Downloads include byte count and SHA-256. Transfers refuse to replace an existing file unless you pass `--overwrite`. Use `cp` or `mv` to organize remote files, and `rm --yes` for confirmed batch deletion. `--dry-run` prints a proposed change before connecting or saving. Interactive users can run the command with no arguments for the REPL.

Downloads stage the complete file in the destination directory. On Unix filesystems without hardlinks, such as FAT or exFAT, the CLI may briefly expose an empty destination while replacing its exclusive reservation with the completed file.

## Encrypted backups

```text
cli-anything-tele2drive backup files "./Documents" /Backups/documents.t2dbackup
cli-anything-tele2drive backup image "./system-image.img" /Backups/system.t2dbackup
cli-anything-tele2drive backup restore /Backups/documents.t2dbackup "./Recovered documents"
```

`backup files` archives one regular file or directory. `backup image` accepts an existing system image file or a complete native backup set stored in a directory. Create the image or backup set with your OS imaging tool before uploading it. To recover the system, restore the encrypted backup to a new directory and hand the recovered image or backup set to the compatible OS recovery tool.

File backups skip symbolic links, special files, other mounted filesystems, and the active Tele2Drive profile and cache. Image backup sets require supported entries throughout.

Run backup commands using a signed-in CLI profile. Enter a separate backup passphrase of at least 12 characters. It will be required each time you restore that backup. For automation, supply it from a private secret store as `T2D_BACKUP_PASSWORD`. `--dry-run` previews source and destination paths without accessing Telegram. To recover from an index checkpoint failure after successful upload, retry with `sync backup` from the same CLI profile.

## Mount or serve

Run the [one-command installer](https://github.com/SupratimSircar05/Tele2Drive-Universal#one-command) to set up rclone and the filesystem driver. Follow the [macOS approval steps](https://github.com/SupratimSircar05/Tele2Drive-Universal#mount-in-your-file-manager) if prompted. Then choose the command for your platform.

| Platform | Command |
|---|---|
| Windows | `cli-anything-tele2drive mount T:` |
| macOS or Linux | `cli-anything-tele2drive mount "/path/to/empty-folder"` |
| All | `cli-anything-tele2drive serve` |

The mount and WebDAV server run until interrupted with Ctrl+C. `serve` prints a private connection descriptor path. While it runs, other terminals can use `--connection PATH ls /` and the same file commands without opening the profile again. Protect the descriptor as a credential. Its token authorizes access to the active drive and changes when the server restarts. Choose a descriptor in your own local directory when overriding its path.

## Sync and encryption

Run `sync conversations` to see exact Telegram conversation keys. Use `sync select KEY` to enable import, `sync select KEY --unselected` to disable it, and `sync run` to import new items. Run `sync backup` if an index upload failed after a change was saved locally.

Use `encrypt on` to enable encryption for new uploads. `encrypt unlock` unlocks already-encrypted files with their file encryption password. This password belongs to the Telegram drive and is separate from the CLI profile password.

## Verify the installation

```sh
cli-anything-tele2drive --version
cli-anything-tele2drive --json status
```

To run the installed-command tests from the source checkout, install `pytest` in the same Python environment. Set `CLI_ANYTHING_FORCE_INSTALLED=1` and `TELE2DRIVE_BACKEND` to the absolute checkout path, then run:

```sh
python -m pytest -v agent-harness/cli_anything/tele2drive/tests
```

The tests use the production WebDAV engine and a temporary stand-in for the remote Telegram channel. See [the test plan and results](tests/TEST.md).

The interactive shell uses the REPL skin from [HKUDS CLI-Anything](https://github.com/HKUDS/CLI-Anything) under Apache-2.0. The standalone archive and the Python package include its license.
