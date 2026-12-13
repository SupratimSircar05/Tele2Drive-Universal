# Tele2Drive Universal CLI design

| Desktop action | CLI action | Shared backend |
|---|---|---|
| Configure the Telegram API key | `auth configure` | `Engine.setApiKey` |
| Sign in with phone, code, and optional 2FA | `auth login` | `Engine.sendCode`, `signIn`, and `checkPassword` |
| View login and drive status | `status`, `auth status` | Local profile discovery and `Engine.state` |
| Browse, upload, download, or organize files | `ls`, `mkdir`, `upload`, `download`, `cp`, `mv`, `rm` | `DriveServer` with the native index, upload splitting, encryption, and Telegram range reads |
| Store or recover a file or system image backup | `backup files`, `backup image`, `backup restore` | Shared encrypted backup core, drive storage, and index checkpoint |
| Mount the drive | `mount` | `Engine.mount` and the rclone mount adapter |
| Expose the local connection | `serve` | `Engine.webdavConnection` |
| Import and sync conversations | `sync` | `Engine.listarConversas`, `salvarSync`, and `sincronizar` |
| Manage cache and file encryption | `cache`, `encrypt` | Engine config and upstream encryption methods |

The Click harness starts the Node engine over private newline-delimited JSON pipes. File operations speak WebDAV to the real engine or a running loopback server. The CLI has a separate encrypted local profile. A one-shot profile command holds an OS lock for the engine lifetime, and remote mutations request an index backup before reporting success. A foreground mount or server owns the profile while running. Other local CLI processes can act on that same server through its connection descriptor.

The REPL reuses the selected profile and the one-shot commands. Each command saves its durable changes immediately. WebDAV and Telegram changes take effect on completion and have no CLI undo. Use `--dry-run` to inspect a planned mutation before it is applied.

The backup commands use the same encrypted container as the GUI. The CLI sends the backup passphrase over its private backend pipe. It checks the Telegram index checkpoint after creating a backup and reports a distinct error if the upload completed but the checkpoint could not be confirmed. Closing the CLI pipe signals cancellation of a backup in progress.

See the [CLI usage guide](cli_anything/tele2drive/README.md) and [installed-command test plan](cli_anything/tele2drive/tests/TEST.md).
