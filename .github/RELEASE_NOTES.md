This release candidate protects newer file data from overlapping uploads that finish out of order. It also fixes stale mount state after macOS detaches an FSKit drive, hardens backup cancellation and index publishing, protects account data when switching Telegram accounts, and verifies that the packaged CLI reports the matching version.

The installer sets up native mounting on Windows, macOS, and Linux. Rerun the same command to repair or update individual components while keeping your existing profiles, keys, and drive data.

## Download

Choose the files for your operating system and architecture. **x64** is for Intel and AMD 64-bit systems. **arm64** is for Apple silicon and other 64-bit ARM systems.

| Platform | Desktop app | Standalone CLI |
| --- | --- | --- |
| Windows | EXE installer or portable ZIP | CLI ZIP |
| macOS | DMG | CLI tar.gz |
| Linux | AppImage or GUI tar.gz | CLI tar.gz |

Extract the whole CLI archive and keep its `backend` directory next to the executable. Check the download against `SHA256SUMS`. The Windows and Linux candidate packages are unsigned, and the macOS candidate is ad-hoc signed. Developer ID notarization and Windows Authenticode signing are part of the stable release workflow.

## Back up and restore

- A file backup archives a selected file or folder. A system-image backup stores a completed image or backup set from the operating system’s recovery tools.
- Both modes stream an authenticated, passphrase-encrypted backup to the Telegram drive. Restore verifies and extracts it to a new local directory. Use the matching OS recovery tool to apply a restored system image.

Run the [one-command installer](https://supratimsircar05.github.io/Tele2Drive-Universal/#install) to install or update both apps.

## Get started

- Create your own Telegram API credentials at [my.telegram.org](https://my.telegram.org). Sign in through the app or use `cli-anything-tele2drive auth configure YOUR_API_ID` followed by `cli-anything-tele2drive auth login`.
- For native mounting, run the [one-command installer](https://supratimsircar05.github.io/Tele2Drive-Universal/#install). It configures rclone with WinFsp on Windows, macFUSE on macOS, or FUSE3 on Linux. The system may request administrator access, macOS extension approval, or a restart.
- The existing Tele2Drive channel and index format are preserved. The desktop and CLI keep separate local login profiles.

[Installation guide](https://github.com/SupratimSircar05/Tele2Drive-Universal#install) · [CLI reference](https://github.com/SupratimSircar05/Tele2Drive-Universal/tree/main/agent-harness/cli_anything/tele2drive#tele2drive-universal-cli)

Created by [Xerife Tech](https://github.com/XerifeTech-code/xerife-teledisco), with the English fork by [dimzfrantic](https://github.com/dimzfrantic/Tele2Drive). The Universal port is maintained by [Supratim Sircar](https://github.com/SupratimSircar05).
