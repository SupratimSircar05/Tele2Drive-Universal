from contextlib import contextmanager
import json
from pathlib import Path
import subprocess
from threading import Thread

import pytest
from click.testing import CliRunner

from cli_anything.tele2drive import tele2drive_cli
from cli_anything.tele2drive.utils import tele2drive_backend

BACKUP_PASSPHRASE = "synthetic backup passphrase"
PROFILE_PASSPHRASE = "synthetic profile passphrase"


@pytest.fixture
def bridge_launch():
    node, script = tele2drive_backend.find_backend()
    stub = Path(__file__).with_name("backup-bridge-stub.cjs")
    return node, "--require", str(stub), script


def test_backup_protocol_uses_private_input_and_reports_progress(tmp_path, bridge_launch, monkeypatch):
    monkeypatch.setattr(tele2drive_backend, "find_backend", lambda: bridge_launch)
    monkeypatch.setenv("T2D_BACKUP_PASSWORD", BACKUP_PASSPHRASE)
    progress_updates = []
    with tele2drive_backend.Backend(tmp_path, PROFILE_PASSPHRASE) as bridge:
        response = bridge.call(
            "backup-create",
            kind="files",
            source=str(tmp_path),
            remote="/backups/files.t2dbackup",
            passphrase=BACKUP_PASSPHRASE,
            on_progress=progress_updates.append,
        )
    assert response == {
        "kind": "files", "remote": "/backups/files.t2dbackup", "source": str(tmp_path),
        "bytes": 512, "passphraseInherited": False,
    }
    assert progress_updates == [{"phase": "uploading", "bytes": 512}]


def test_backup_protocol_distinguishes_index_failure_and_redacts_secret(tmp_path, bridge_launch, monkeypatch):
    monkeypatch.setattr(tele2drive_backend, "find_backend", lambda: bridge_launch)
    with tele2drive_backend.Backend(tmp_path, PROFILE_PASSPHRASE) as bridge:
        with pytest.raises(tele2drive_backend.BackendError, match="uploaded, but its drive index was not confirmed"):
            bridge.call(
                "backup-create", kind="image", source=str(tmp_path),
                remote="/checkpoint.t2dbackup", passphrase=BACKUP_PASSPHRASE,
            )
        with pytest.raises(tele2drive_backend.BackendError, match=r"Synthetic failure with \[redacted\]") as error:
            bridge.call(
                "backup-create", kind="files", source=str(tmp_path),
                remote="/redact.t2dbackup", passphrase=BACKUP_PASSPHRASE,
            )
        assert BACKUP_PASSPHRASE not in str(error.value)
        restored = bridge.call(
            "backup-restore", remote="/checkpoint.t2dbackup",
            destination=str(tmp_path / "restore"), passphrase=BACKUP_PASSPHRASE,
        )
        assert restored["destination"] == str(tmp_path / "restore")


@pytest.mark.parametrize("control", ["eof", "shutdown"])
def test_backup_protocol_cancels_from_frontend(tmp_path, bridge_launch, monkeypatch, control):
    monkeypatch.setattr(tele2drive_backend, "find_backend", lambda: bridge_launch)
    with tele2drive_backend.Backend(tmp_path, PROFILE_PASSPHRASE) as bridge:
        process = bridge.process
        request = {
            "op": "backup-create", "kind": "files", "source": str(tmp_path),
            "remote": "/cancel.t2dbackup", "passphrase": BACKUP_PASSPHRASE, "progress": True,
        }
        process.stdin.write(json.dumps(request) + "\n")
        process.stdin.flush()
        assert json.loads(process.stdout.readline())["event"] == "progress"
        replies = []
        reader = Thread(target=lambda: replies.append(process.stdout.read()), daemon=True)
        reader.start()
        try:
            if control == "eof":
                process.stdin.close()
            else:
                # Keep the pipe open to verify that the frame alone cancels.
                process.stdin.write('{"op":"shutdown"}\n')
                process.stdin.flush()
            assert process.wait(timeout=8) == 0
        finally:
            if process.poll() is None:
                process.kill()
                process.wait(timeout=5)
            reader.join(timeout=5)
        assert not reader.is_alive()
        assert json.loads(replies[0]) == {
            "ok": False,
            "error": "Backup cancelled when the frontend closed.",
        }


@pytest.mark.parametrize(("mode", "expected"), [
    ("files", "backup-create"), ("image", "backup-create"), ("restore", "backup-restore"),
])
def test_cli_routes_backup_without_echoing_passphrase(tmp_path, monkeypatch, mode, expected):
    calls = []

    class BridgeFixture:
        def call(self, operation, *, on_progress=None, **arguments):
            calls.append((operation, arguments))
            return {"bytes": 512}

    @contextmanager
    def profile(_options):
        yield BridgeFixture()

    monkeypatch.setattr(tele2drive_cli, "profile_backend", profile)
    monkeypatch.setenv("T2D_BACKUP_PASSWORD", BACKUP_PASSPHRASE)
    remote = "/Backups/snapshot.t2dbackup"
    destination = tmp_path / "Restored files"
    if mode == "restore":
        arguments = [remote, str(destination)]
        expected_arguments = {"remote": remote, "destination": str(destination)}
    else:
        arguments = [str(tmp_path), remote]
        expected_arguments = {"remote": remote, "source": str(tmp_path), "kind": mode}

    result = CliRunner().invoke(tele2drive_cli.cli, ["--json", "backup", mode, *arguments])

    assert result.exit_code == 0, result.output
    assert json.loads(result.output) == {"ok": True, "data": {"bytes": 512}}
    assert calls == [("connect", {}), (expected, {**expected_arguments, "passphrase": BACKUP_PASSPHRASE})]
    assert BACKUP_PASSPHRASE not in result.output
