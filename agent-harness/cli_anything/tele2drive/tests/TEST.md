# CLI test plan

| Suite | Planned coverage |
|---|---|
| `test_core.py` | Loopback endpoint validation, remote path escaping, platform profile paths, profile locking, and local download publication |
| `test_full_e2e.py` | Installed command help and JSON status, encrypted profile persistence, dry runs, and authenticated file transfers against the app's WebDAV service |

The file workflow starts the actual Tele2Drive WebDAV server and index in a temporary directory. A disk-backed fixture supplies Telegram storage callbacks so no account or network access outside localhost is needed. The installed CLI creates a folder, uploads deterministic binary data with a Unicode filename, lists it, checks duplicate protection, downloads it, and checks byte identity and SHA-256. It then copies, renames, and deletes the file. A failed download must leave the destination untouched.

The profile workflow configures a syntactically valid synthetic Telegram key offline, checks encrypted on-disk storage, then confirms that reopening requires the correct profile password. Tests cover only the local API boundary. Live Telegram authentication, kernel mounts, and OS integration require separate credentials and platform-specific runs.

## Installed-command results

macOS arm64, Python 3.12, Node.js 24. These 29 checks ran with `CLI_ANYTHING_FORCE_INSTALLED=1`.

```text
============================= test session starts ==============================
platform darwin -- Python 3.12.13, pytest-9.2.0, pluggy-1.7.0
configfile: pyproject.toml
collecting ... collected 29 items

agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[file] PASSED [  3%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[/folder//bad] PASSED [  6%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[/../escape] PASSED [ 10%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[/a/./b] PASSED [ 13%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[/bad\x00name] PASSED [ 17%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_invalid_remote_path[\\windows] PASSED [ 20%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_wire_path_encodes_filename_delimiters PASSED [ 24%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_device_and_stream_paths_rejected[\\\\.\\NUL] PASSED [ 27%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_device_and_stream_paths_rejected[\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1] PASSED [ 31%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_device_and_stream_paths_rejected[NUL.txt] PASSED [ 34%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_device_and_stream_paths_rejected[C:\\data\\COM\xb9.log] PASSED [ 37%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_device_and_stream_paths_rejected[report.txt:stream] PASSED [ 41%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_windows_standard_paths_accepted PASSED [ 44%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[http://example.org:1234/] PASSED [ 48%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[https://127.0.0.1:1234/] PASSED [ 51%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[http://127.0.0.1/] PASSED [ 55%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[http://user@127.0.0.1:1234/] PASSED [ 58%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[http://127.0.0.1:1234/index] PASSED [ 62%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_non_local_or_non_root_connection_rejected[http://127.0.0.1:1234/?x=1] PASSED [ 65%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_connection_requires_valid_secret PASSED [ 68%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_platform_profile_paths PASSED [ 72%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_profile_lock_excludes_second_open PASSED [ 75%]
agent-harness/cli_anything/tele2drive/tests/test_core.py::test_publish_fallback_no_overwrite PASSED [ 79%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_installed_help_and_status PASSED [ 82%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_dry_run_leaves_profile_absent PASSED [ 86%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_profile_encrypted_and_reopened PASSED [ 89%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_real_webdav_round_trip_and_mutations PASSED [ 93%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_webdav_rejects_wrong_connection PASSED [ 96%]
agent-harness/cli_anything/tele2drive/tests/test_full_e2e.py::TestCLISubprocess::test_empty_file_round_trip PASSED [100%]

============================== 29 passed in 3.57s ==============================
```
