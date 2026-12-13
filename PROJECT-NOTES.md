# Port and build notes

The Universal fork starts from [Tele2Drive 398d2b1](https://github.com/dimzfrantic/Tele2Drive/tree/398d2b1af6ad614797206bf064de8a1151c23701). The preceding port history and Windows-only limitations are recorded in the [upstream project notes](https://github.com/dimzfrantic/Tele2Drive/blob/398d2b1af6ad614797206bf064de8a1151c23701/PROJECT-NOTES.md).

## What was shipped upstream

The investigation opened the public v0.11.1 portable release without executing it. Its SHA-256 was `cd46beef8b018be2d5a78051a75df3d6860d594ed6d2d205bb1eb3c92a7a22cf`, matching the [GitHub release asset](https://github.com/dimzfrantic/Tele2Drive/releases/tag/v0.11.1).

| Observation | Evidence |
| --- | --- |
| The outer portable launcher is an x86 PE executable. | REA PE resource inventory `ev_895d2c85fbc07741ff239ac4cbd1240d6ff50978295387708419c0ee63163f06`. |
| The NSIS launcher contains an `app-64.7z` payload. Its member listing includes an Electron app, `resources/app.asar`, `rclone.exe`, and `winfsp.msi`. | Read-only 7-Zip inventory of the checksum-matched binary. |
| The archived Electron entry point and app modules include the renderer/preload boundary, storage engine, local WebDAV server, and native mounting module. | REA static JavaScript graph `ev_d971ee703de1abde53993aa78cfd639631b42c087a0188a2806b5b7fab8da004`, on ASAR SHA-256 `cc363546e9825821fb391313c191301ce4429dd23e32ca98328b70b9dc15dade`. |

The static analysis had incomplete graph coverage. The architecture and feature behavior were traced further in the public source. No native Windows runtime results are inferred from the package inspection.

## How the port fits together

| Layer | Responsibility |
| --- | --- |
| `main.js`, `preload.js`, `renderer/` | Electron desktop UI, login, saved settings, tray and native file picker |
| `agent-harness/`, `src/cli-backend.js` | Established CLI-Anything layout, interactive shell, JSON output, and a local stdio bridge into the engine |
| `src/engine.js`, `src/telegram.js` | Telegram authorization and storage, index synchronization, folder channels, caches and encryption |
| `src/webdav.js` | Local authenticated WebDAV, range reads, and create-only uploads |
| `src/mount.js` | rclone lifecycle, drive letters on Windows, empty mount folders on macOS and Linux |

The mount reuses WebDAV over loopback, so a working WebDAV client can access the drive independently of FUSE. rclone uses a short-lived bearer token passed through its environment. General WebDAV clients can use HTTP Basic with the separate local WebDAV password. The server binds to `127.0.0.1`.

The Windows Explorer thumbnail worker remains Windows-specific. File reads, indexing, and the disk cache work through the common engine. The names and version markers used to find existing Telegram channels and indexes are retained.

## Release validation

`npm test` exercises index merges, encryption and ranged reads, folder-channel logic, and WebDAV transfer semantics with a disk-backed test fixture standing in for Telegram. `npm run test:ui` opens the renderer in Electron and checks the first-run flow and platform-specific drive controls. To check the actual native filesystem path on a machine with rclone and the appropriate driver, run the drive test with `TELE2DRIVE_TEST_NATIVE=1` in its environment.

The [CLI test plan](agent-harness/cli_anything/tele2drive/tests/TEST.md) documents the installed-command tests. Build the wheel with `python -m build --wheel agent-harness`. The standalone CLI packager pairs the CLI with a pinned Node runtime and the production drive engine.

The [release workflow](.github/workflows/release.yml) runs the tests on native Windows, macOS, and Linux runners for x64 and arm64. It verifies the asset set and generates `SHA256SUMS` before publishing a version tag. CI uses a local storage fixture for Telegram and does not require a user's login, a Telegram API secret, or a loaded filesystem driver.
