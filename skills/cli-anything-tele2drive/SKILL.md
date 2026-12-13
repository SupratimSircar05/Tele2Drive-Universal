---
name: cli-anything-tele2drive
description: Operate Tele2Drive Universal from a terminal. Use it to inspect a Telegram drive, transfer files, sync conversations, or run local WebDAV or filesystem mounting.
---

# Tele2Drive Universal CLI

Use the standalone CLI archive for Windows, macOS, or Linux, or install the Python CLI with a Node.js 22+ Tele2Drive backend. Run `cli-anything-tele2drive --help` and `cli-anything-tele2drive --json status` to confirm availability.

Place `--json`, `--profile PATH`, or `--connection FILE` before the command. JSON mode emits one object with `ok` and either `data` or `error`. A failed command exits nonzero. Run without arguments for an interactive REPL.

| Commands | Use |
|---|---|
| `auth configure API_ID`, `auth login`, `auth status [--connect]`, `auth logout` | Set up and verify the CLI profile |
| `ls [REMOTE]`, `mkdir REMOTE` | Inspect and create folders |
| `upload LOCAL REMOTE`, `download REMOTE LOCAL` | Stream files through WebDAV |
| `cp SOURCE DESTINATION`, `mv SOURCE DESTINATION`, `rm REMOTE` | Organize remote files |
| `serve`, `mount [TARGET]` | Keep loopback WebDAV or a system mount running |
| `sync conversations`, `sync select KEY`, `sync run`, `sync backup` | Import from selected conversations and persist the index |
| `cache direct`, `cache disk --size GIB`, `encrypt on\|off\|unlock` | Set mount caching or file encryption |

Examples:

```sh
cli-anything-tele2drive --json ls /Backups
cli-anything-tele2drive --json upload ./archive.zip /Backups/archive.zip --dry-run
cli-anything-tele2drive --json download /Backups/archive.zip ./archive-copy.zip
cli-anything-tele2drive --json --connection ./connection.json ls /
```

Use Unix-style remote paths on all operating systems. Check target paths first. File writes protect existing destinations unless `--overwrite` is passed. Deletion recursively removes directories and requires `--yes` in noninteractive use. Download responses include the SHA-256 of the bytes written. If a command says it saved locally but failed to back up the remote index, run `sync backup` before retrying the original mutation.

Use a private secret store for `T2D_PROFILE_PASSWORD` and hand Telegram login prompts to the user. Avoid placing secrets in command arguments or automation output. Treat files printed by `serve` as credentials. Use the active server's `--connection FILE` when the CLI profile is locked by a foreground mount or server.
