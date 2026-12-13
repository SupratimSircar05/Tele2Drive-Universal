"""Exercise published packages and mount-tool provisioning on a native host."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import runpy
import subprocess
import sys
import tempfile


REPO = Path(__file__).resolve().parents[1]
INSTALLER = REPO / "install.py"
PROJECT = "SupratimSircar05/Tele2Drive-Universal"
APP = "Tele2Drive Universal"
CLI = "cli-anything-tele2drive"


def file_digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def installer_env(tool):
    env = os.environ.copy()
    for variable in ("TELE2DRIVE_GUI_PROFILE", "TELE2DRIVE_BACKEND", "TELE2DRIVE_RCLONE"):
        env.pop(variable, None)
    # Force the managed download path even on runners with a compatible system rclone.
    env["PATH"] = os.pathsep.join(
        directory for directory in env.get("PATH", "").split(os.pathsep)
        if directory and not (Path(directory.strip('"')) / tool).is_file()
    )
    return {**env, "PYTHONUTF8": "1"}


def install(prefix, version, tool, *extra, expected=0):
    result = subprocess.run(
        [sys.executable, str(INSTALLER), "--prefix", str(prefix), "--version", version, *extra],
        env=installer_env(tool), capture_output=True, encoding="utf-8", errors="replace", timeout=480,
    )
    print(result.stdout, end="", flush=True)
    if result.stderr:
        print(result.stderr, end="", file=sys.stderr, flush=True)
    assert result.returncode == expected, (result.returncode, expected)
    return result.stdout + result.stderr


def run(*command):
    env = os.environ.copy()
    env.pop("TELE2DRIVE_BACKEND", None)
    return subprocess.check_output(command, text=True, encoding="utf-8", timeout=45, env=env)


def gui_path(current, host):
    return {
        "windows": current / "gui" / f"{APP}.exe",
        "macos": current / "gui" / f"{APP}.app" / "Contents" / "MacOS" / APP,
        "linux": current / "gui" / "tele2drive-universal",
    }[host]


def verify_programs(current, version, host):
    gui = gui_path(current, host)
    cli = current / "cli" / (CLI + (".exe" if host == "windows" else ""))
    for executable in (gui, cli):
        assert executable.is_file() and os.access(executable, os.X_OK), executable
        assert executable.resolve().is_relative_to(current), executable
    if host == "macos":
        bundle = gui.parents[2]
        run("/usr/bin/codesign", "--verify", "--deep", "--strict", str(bundle))
    expected = re.sub(r"-(alpha|beta|rc)\.", lambda m: {"alpha": "a", "beta": "b", "rc": "rc"}[m[1]],
                      version.removeprefix("v"))
    assert run(str(cli), "--version").strip().endswith("version " + expected)
    with tempfile.TemporaryDirectory() as profile:
        payload = json.loads(run(str(cli), "--json", "--profile", profile, "status"))
    assert payload["ok"] and payload["data"]["configured"] is False, payload
    backend = Path(payload["data"]["backend"]).resolve()
    assert backend.is_file() and backend.is_relative_to(current / "cli"), backend


def verify_running_program_guard(current, host):
    installer = runpy.run_path(str(INSTALLER))
    node = current / "cli" / "backend" / ("node.exe" if host == "windows" else "node")
    with subprocess.Popen([str(node), "-e", "console.log('ready');setTimeout(()=>{},10000)"],
                          stdout=subprocess.PIPE, text=True) as running:
        try:
            assert running.stdout.readline().strip() == "ready"
            assert installer["program_in_use"](current, platform.system()), current
        finally:
            running.terminate()
            running.wait(timeout=10)


def verify_rclone(prefix, host, arch, tool):
    managed = prefix / "deps" / "rclone"
    binary = managed / tool
    receipt = json.loads((managed / "receipt.json").read_text(encoding="utf-8"))
    upstream_target = "osx" if host == "macos" else host
    upstream_machine = "amd64" if arch == "x64" else arch
    assert receipt["platform"] == f"{upstream_target}-{upstream_machine}", receipt
    assert binary.is_file() and os.access(binary, os.X_OK) and not binary.is_symlink()
    assert receipt["sha256"] == file_digest(binary), receipt
    version = run(str(binary), "version")
    assert version.splitlines()[0] == "rclone " + receipt["version"], version
    assert re.search(rf"^\s*- os/arch:\s*{upstream_machine}(?:\s|$)", version, re.MULTILINE), version
    assert "rclone mount" in run(str(binary), "mount", "--help")
    print(f"Verified managed rclone {receipt['version']} and its recorded SHA-256.", flush=True)
    return managed


def fingerprint(file):
    stat = file.stat()
    return stat.st_dev, stat.st_ino, stat.st_mtime_ns, file_digest(file)


def check_data(files):
    for file, original in files.items():
        assert file.read_bytes() == original, f"Custom data was altered at {file}"


def exercise(prefix, version, host, arch, system_driver):
    tool = "rclone.exe" if host == "windows" else "rclone"
    current = prefix / "current"
    state = current / ".install-state.json"
    marker = current / ".install-id"
    first = install(prefix, version, tool)
    assert "add --with-system-driver" in first, first
    verify_programs(current, version, host)
    verify_running_program_guard(current, host)
    managed = verify_rclone(prefix, host, arch, tool)
    original_rclone = fingerprint(managed / tool)
    original_gui = fingerprint(gui_path(current, host))
    original_state = state.read_bytes()
    original_marker = marker.read_text(encoding="utf-8")
    assert original_marker.startswith(f"{PROJECT}\n{version}\n"), original_marker

    files = {
        prefix / "custom user profile" / "profile.json": b'{"fixture": "profile"}',
        prefix / "custom user profile" / "chave-local.bin": b"synthetic secret\x00\x8f\xff",
        current / "custom data" / "indice.json": b'{"fixture": "index"}',
        current / "custom data" / "indice-base.json": b'{"fixture": "index base"}',
        prefix / "an unmanaged sibling" / "keep.bin": b"unmanaged\x00\xff",
    }
    for file, content in files.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(content)

    unchanged = install(prefix, version, tool)
    assert "GUI is up to date." in unchanged and "CLI is up to date." in unchanged
    assert state.read_bytes() == original_state
    assert fingerprint(managed / tool) == original_rclone
    assert fingerprint(gui_path(current, host)) == original_gui
    check_data(files)

    cli = current / "cli"
    damaged = cli / "backend" / "package-lock.json"
    original_lock = file_digest(damaged)
    damaged.unlink()
    protected = cli / "nested custom profile" / "profile.json"
    protected.parent.mkdir()
    protected.write_bytes(b'{"fixture": "do not discard nested profile"}')
    protected_content = protected.read_bytes()

    refused = install(prefix, version, tool, expected=1)
    assert "left untouched" in refused and "Found data or an untracked file" in refused, refused
    assert protected.read_bytes() == protected_content and not damaged.exists()
    assert state.read_bytes() == original_state
    assert fingerprint(gui_path(current, host)) == original_gui
    check_data(files)

    moved = protected.parent.replace(prefix / "recovered custom profile") / protected.name
    files[moved] = protected_content
    repaired = install(prefix, version, tool)
    assert "GUI is up to date." in repaired and "CLI is up to date." not in repaired, repaired
    assert file_digest(damaged) == original_lock
    assert fingerprint(gui_path(current, host)) == original_gui
    assert fingerprint(managed / tool) == original_rclone
    assert state.read_bytes() != original_state
    assert not (prefix / ".program-update").exists()
    check_data(files)
    verify_programs(current, version, host)

    # Simulate termination after moving the old CLI aside and activating a
    # partially written replacement. The next installer invocation rolls back.
    update = prefix / ".program-update"
    update.mkdir()
    (update / ".owner").write_text(PROJECT, encoding="utf-8")
    (update / "journal.json").write_text(json.dumps({
        "generation": "fixture-interrupted-generation",
        "components": {"cli": True}, "marker": original_marker,
    }), encoding="utf-8")
    cli.replace(update / "old-cli")
    cli.mkdir()
    (cli / "interrupted-program").touch()
    stable_state = state.read_bytes()
    restored = install(prefix, version, tool, "--skip-mount-tools")
    assert "Recovering the previous program files" in restored
    assert "rclone v" not in restored and "add --with-system-driver" not in restored
    assert not update.exists() and not (cli / "interrupted-program").exists()
    assert state.read_bytes() == stable_state and file_digest(damaged) == original_lock
    assert fingerprint(managed / tool) == original_rclone
    check_data(files)
    print("Install, repeat, protected-data refusal, CLI-only repair and crash recovery verified.", flush=True)

    if system_driver:
        provisioned = install(prefix, version, tool, "--with-system-driver")
        assert "Mount dependencies are ready." in provisioned or re.search(r"^Mount setup: .+", provisioned, re.MULTILINE)
        check_data(files)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--platform", required=True, choices=("windows", "macos", "linux"))
    parser.add_argument("--arch", required=True, choices=("x64", "arm64"))
    parser.add_argument("--scratch", type=Path)
    parser.add_argument("--system-driver", action="store_true", help="Provision a system driver on a disposable test host.")
    args = parser.parse_args()
    if args.system_driver and os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        parser.error("--system-driver is only for disposable GitHub-hosted runners")
    host = {"Windows": "windows", "Darwin": "macos", "Linux": "linux"}[platform.system()]
    arch = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}[platform.machine().lower()]
    assert (host, arch) == (args.platform, args.arch), (host, arch)
    with tempfile.TemporaryDirectory(prefix="Tele2Drive installer smoke ", dir=args.scratch) as temp:
        exercise(Path(temp).resolve() / "isolated prefix", args.version, host, arch, args.system_driver)


if __name__ == "__main__":
    main()
