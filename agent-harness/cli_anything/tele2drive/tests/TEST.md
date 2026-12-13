# CLI test plan

| Suite | Planned coverage |
|---|---|
| `test_core.py` | Loopback endpoint validation, remote path escaping, platform profile paths, profile locking, and local download publication |
| `test_full_e2e.py` | Installed command help and JSON status, encrypted profile persistence, dry runs, and authenticated file transfers against the app's WebDAV service |
| `test_backup_cli.py` | CLI backup command routing, secret handling, cancellation on bridge close, and distinction between an upload and a durable remote index |

The file workflow starts the actual Tele2Drive WebDAV server and index in a temporary directory. A disk-backed fixture supplies Telegram storage callbacks so no account or network access outside localhost is needed. The installed CLI creates a folder, uploads deterministic binary data with a Unicode filename, lists it, checks duplicate protection, downloads it, and checks byte identity and SHA-256. It then copies, renames, and deletes the file. A failed download must leave the destination untouched.

The profile workflow configures a syntactically valid synthetic Telegram key offline, checks encrypted on-disk storage, then confirms that reopening requires the correct profile password. Tests cover only the local API boundary. Live Telegram authentication, kernel mounts, and OS integration require separate credentials and platform-specific runs.

The backup workflow checks what the CLI sends to the shared engine and how it reports success, interruption, and index checkpoint failures. The fixture supplies local backend dependencies so these tests can run without a Telegram account. Installed-command dry runs exercise both source modes and restoration without creating a profile or touching the destination.

## Installed-command results

macOS arm64, Python 3.12, Node.js 24. These 40 checks ran with `CLI_ANYTHING_FORCE_INSTALLED=1`.

```text
============================= test session starts ==============================
platform darwin -- Python 3.12.13, pytest-9.2.0, pluggy-1.7.0
configfile: pyproject.toml
collecting ... collected 40 items

agent-harness/cli_anything/tele2drive/tests/test_backup_cli.py::test_backup_protocol_uses_private_input_and_reports_progress PASSED [  2%]
agent-harness/cli_anything/tele2drive/tests/test_backup_cli.py::test_backup_protocol_distinguishes_index_failure_and_redacts_secret PASSED [  5%]
agent-harness/cli_anything/tele2drive/tests/test_backup_cli.py::test_backup_protocol_cancels_from_frontend[eof] PASSED [  7%]
agent-harness/cli_anything/tele2drive/tests/test_backup_cli.py::test_backup_protocol_cancels_from_frontend[shutdown] PASSED [ 10%]
agent-harness/cli_anything/tele2drive/tests/test_backup_cli.py::test_cli_routes_backup_without_echoing_passphrase[files-backup-create] PASSED [ 12%]
agent-harness/cli_anything/tele2drive/tests/test_backup_cli.py::test_cli_routes_backup_without_echoing_passphrase[image-backup-create] PASSED [ 15%]
agent-harness/cli_anything/tele2drive/tests/test_backup_cli.py::test_cli_routes_backup_without_echoing_passphrase[restore-backup-restore] PASSED [ 17%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[file] PASSED [ 20%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[/folder//bad] PASSED [ 22%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[/../escape] PASSED [ 25%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[/a/./b] PASSED [ 27%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[/bad\x00name] PASSED [ 30%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[\\windows] PASSED [ 32%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_wire_path_encodes_filename_delimiters PASSED [ 35%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_device_and_stream_paths_rejected[\\\\.\\NUL] PASSED [ 37%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_device_and_stream_paths_rejected[\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1] PASSED [ 40%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_device_and_stream_paths_rejected[NUL.txt] PASSED [ 42%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_device_and_stream_paths_rejected[C:\\data\\COM\xb9.log] PASSED [ 45%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_device_and_stream_paths_rejected[report.txt:stream] PASSED [ 47%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_standard_paths_accepted PASSED [ 50%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[http://example.org:1234/] PASSED [ 52%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[https://127.0.0.1:1234/] PASSED [ 55%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[http://127.0.0.1/] PASSED [ 57%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[http://user@127.0.0.1:1234/] PASSED [ 60%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[http://127.0.0.1:1234/index] PASSED [ 62%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[http://127.0.0.1:1234/?x=1] PASSED [ 65%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_connection_requires_valid_secret PASSED [ 67%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_platform_profile_paths PASSED [ 70%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_profile_lock_excludes_second_open PASSED [ 72%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_publish_fallback_no_overwrite PASSED [ 75%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_installed_help_and_status PASSED [ 77%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_dry_run_leaves_profile_absent PASSED [ 80%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_backup_dry_run_leaves_profile_and_destination_untouched[files] PASSED [ 82%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_backup_dry_run_leaves_profile_and_destination_untouched[image] PASSED [ 85%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_backup_dry_run_leaves_profile_and_destination_untouched[restore] PASSED [ 87%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_backup_restore_refuses_existing_destination PASSED [ 90%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_profile_encrypted_and_reopened PASSED [ 92%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_real_webdav_round_trip_and_mutations PASSED [ 95%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_webdav_rejects_wrong_connection PASSED [ 97%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_empty_file_round_trip PASSED [100%]

============================== 40 passed in 2.79s ==============================
```

A separate local smoke test ran both backup modes through Click, the Node bridge, and the production backup and WebDAV modules. A temporary disk-backed store supplied the Telegram callbacks. It restored the exact bytes of a 2.6 MB directory backup and an image-file fixture. The smoke test used offline authentication and index-checkpoint fixtures.
