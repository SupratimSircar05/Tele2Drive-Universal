from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

import pytest

from cli_anything.tele2drive.utils.tele2drive_backend import find_backend


def _resolve_cli(name):
    executable = shutil.which(name)
    if executable:
        return [executable]
    if os.environ.get("CLI_ANYTHING_FORCE_INSTALLED") == "1":
        raise RuntimeError(f"{name} missing from PATH. Install the CLI with pip first.")
    return [sys.executable, "-m", "cli_anything.tele2drive"]


@pytest.fixture
def dav(tmp_path):
    node, script = find_backend()
    script_dir = Path(script).parents[1]
    descriptor = tmp_path / "connection.json"
    process = subprocess.Popen(
        [node, str(Path(__file__).with_name("dav-fixture.js")), str(script_dir), str(tmp_path)],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    try:
        deadline = time.monotonic() + 10
        while not descriptor.exists() and time.monotonic() < deadline and process.poll() is None:
            time.sleep(0.05)
        assert descriptor.exists(), "The application's WebDAV fixture failed to start."
        yield descriptor
    finally:
        process.stdin.close()
        try:
            exit_code = process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            raise
        finally:
            errors = process.stderr.read().decode("utf-8")
            process.stderr.close()
        assert exit_code == 0, errors


class TestCLISubprocess:
    def _run(self, *arguments, env=None, success=True, json_mode=True):
        command = _resolve_cli("cli-anything-tele2drive")
        if json_mode:
            command += ["--json"]
        result = subprocess.run(
            [*command, *map(str, arguments)],
            env=env,
            capture_output=True,
            encoding="utf-8",
            timeout=30,
        )
        assert (result.returncode == 0) == success, (result.stdout, result.stderr)
        if json_mode:
            payload = json.loads(result.stdout)
            assert payload["ok"] == success
            return payload.get("data") if success else payload["error"]
        return result.stdout

    def test_installed_help_and_status(self, tmp_path):
        assert "Manage a Telegram-backed drive" in self._run("--help", json_mode=False)
        result = self._run("--profile", tmp_path, "status")
        assert result["configured"] is False
        assert Path(result["backend"]).name == "cli-backend.js"

    def test_dry_run_leaves_profile_absent(self, tmp_path):
        profile = tmp_path / "untouched"
        data = self._run("--profile", profile, "mkdir", "/folder", "--dry-run")
        assert data == {"dryRun": True, "operation": "mkdir", "path": "/folder"}
        assert not profile.exists()

    @pytest.mark.parametrize("mode", ["files", "image", "restore"])
    def test_backup_dry_run_leaves_profile_and_destination_untouched(self, tmp_path, mode):
        profile = tmp_path / "untouched"
        source = tmp_path / "source"
        source.mkdir()
        image = source / "sample.img"
        image.write_bytes(b"offline image fixture")
        remote = "/Backups/sample.t2dbackup"
        destination = tmp_path / "restored"
        if mode == "restore":
            arguments = (remote, destination)
            expected = {"remote": remote, "destination": str(destination)}
        else:
            arguments = (image if mode == "image" else source, remote)
            expected = {"source": str(arguments[0]), "remote": remote}
        data = self._run("--profile", profile, "backup", mode, *arguments, "--dry-run")
        assert data == {"dryRun": True, "operation": f"backup {mode}", **expected}
        assert not profile.exists()
        assert not destination.exists()
        assert image.read_bytes() == b"offline image fixture"

    def test_backup_restore_refuses_existing_destination(self, tmp_path):
        with_file = tmp_path / "keep.txt"
        with_file.write_text("keep", encoding="utf-8")
        error = self._run("backup", "restore", "/snapshot.t2dbackup", tmp_path, "--dry-run", success=False)
        assert "Choose a new destination directory" in error
        assert with_file.read_text(encoding="utf-8") == "keep"

    def test_profile_encrypted_and_reopened(self, tmp_path):
        synthetic_hash = "1234567890abcdef" * 2
        env = {
            **os.environ,
            "T2D_PROFILE_PASSWORD": "fixture-password-123",
            "T2D_API_HASH": synthetic_hash,
        }
        created = self._run("--profile", tmp_path, "auth", "configure", "123456", env=env)
        assert created["apiId"] == "123456"
        assert created["savedLogin"] is False
        profile = (tmp_path / "profile.json").read_text(encoding="utf-8")
        assert synthetic_hash not in profile
        assert "123456" not in profile
        assert self._run("--profile", tmp_path, "auth", "status", env=env)["apiId"] == "123456"
        wrong = {**env, "T2D_PROFILE_PASSWORD": "wrong-password-456"}
        assert "Could not unlock" in self._run("--profile", tmp_path, "auth", "status", env=wrong, success=False)

    def test_real_webdav_round_trip_and_mutations(self, tmp_path, dav):
        binary = b"\x00\x1b\x91\xff" + bytes(range(256)) * 5000
        source = tmp_path / "source.bin"
        source.write_bytes(binary)
        copied = tmp_path / "copied.bin"
        dav_args = ("--connection", dav)
        directory = "/Photos #1"
        remote = directory + "/résumé 100%.bin"
        self._run(*dav_args, "mkdir", directory)
        assert self._run(*dav_args, "upload", source, remote)["size"] == len(binary)
        entries = self._run(*dav_args, "ls", directory)
        assert [(entry["path"], entry["size"]) for entry in entries] == [(remote, len(binary))]
        assert "destination already exists" in self._run(*dav_args, "upload", source, remote, success=False)
        remote_copy = directory + "/copy.bin"
        final = directory + "/final.bin"
        self._run(*dav_args, "cp", remote, remote_copy)
        self._run(*dav_args, "mv", remote_copy, final)
        data = self._run(*dav_args, "download", final, copied)
        assert copied.read_bytes() == binary
        assert data["size"] == len(binary)
        assert data["sha256"] == sha256(binary).hexdigest()
        print(f"Verified downloaded binary: {copied} ({len(binary):,} bytes)")
        assert "Destination exists" in self._run(*dav_args, "download", final, copied, success=False)
        self._run(*dav_args, "rm", final, "--yes")
        assert "HTTP 404" in self._run(*dav_args, "download", final, copied, "--overwrite", success=False)
        assert copied.read_bytes() == binary
        assert not list(tmp_path.glob(".tele2drive-*"))

    def test_webdav_rejects_wrong_connection(self, tmp_path, dav):
        value = json.loads(dav.read_text(encoding="utf-8"))
        value["password"] = "f" * 48 if value["password"] != "f" * 48 else "a" * 48
        wrong = tmp_path / "wrong.json"
        wrong.write_text(json.dumps(value), encoding="utf-8")
        error = self._run("--connection", wrong, "ls", "/", success=False)
        assert "HTTP 401" in error
        assert value["password"] not in error

    def test_empty_file_round_trip(self, tmp_path, dav):
        local = tmp_path / "empty"
        restored = tmp_path / "empty-copy"
        local.touch()
        result = self._run("--connection", dav, "upload", local, "/empty")
        assert result["size"] == 0
        result = self._run("--connection", dav, "download", "/empty", restored)
        assert result["sha256"] == sha256(b"").hexdigest()
        assert restored.read_bytes() == b""
