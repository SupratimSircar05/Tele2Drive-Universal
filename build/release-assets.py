"""Collect exactly the supported release assets and generate their checksums."""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path, PurePosixPath


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
ARCHITECTURES = ("x64", "arm64")
GUI_FORMATS = {
    "windows": ("exe", "zip"),
    "macos": ("dmg",),
    "linux": ("AppImage", "tar.gz"),
}
CLI_FORMATS = {"windows": "zip", "macos": "tar.gz", "linux": "tar.gz"}
VERSION = json.loads((ROOT / "package.json").read_text())["version"]


def names(platform, arch):
    suffix = f"v{VERSION}-{platform}-{arch}"
    gui = [f"Tele2Drive-Universal-GUI-{suffix}.{ext}" for ext in GUI_FORMATS[platform]]
    cli = f"Tele2Drive-Universal-CLI-{suffix}.{CLI_FORMATS[platform]}"
    return gui, cli


def verify_asset(path):
    if not path.is_file() or path.stat().st_size < 1024:
        raise RuntimeError(f"Missing or invalidly small release asset: {path}")
    with path.open("rb") as file:
        header = file.read(4)
        if path.suffix == ".dmg":
            file.seek(-512, 2)
            header = file.read(4)
    magic = {
        ".exe": b"MZ",
        ".zip": b"PK",
        ".whl": b"PK",
        ".dmg": b"koly",
        ".AppImage": b"\x7fELF",
        ".gz": b"\x1f\x8b",
    }
    if not header.startswith(magic[path.suffix]):
        raise RuntimeError(f"Unexpected archive format: {path}")


def collect(platform, arch):
    release = DIST / "release"
    release.mkdir(exist_ok=True)
    gui, cli = names(platform, arch)
    for name in gui:
        source = DIST / name
        if platform == "linux" and arch == "x64" and source.suffix == ".AppImage" and not source.exists():
            # electron-builder uses the AppImage architecture label in its output filename.
            source = DIST / name.replace("-linux-x64.AppImage", "-linux-x86_64.AppImage")
        verify_asset(source)
        shutil.copy2(source, release / name)
    verify_asset(release / cli)


def windows_signature(artifact):
    subprocess.run([
        "pwsh", "-NoProfile", "-NonInteractive", "-File", str(ROOT / "build" / "sign-windows.ps1"),
        "-Artifact", str(artifact), "-VerifyOnly",
    ], check=True)


def verify_windows_release(directory, arch):
    if os.name != "nt":
        raise RuntimeError("Authenticode verification requires a native Windows runner.")
    (installer, portable), standalone = names("windows", arch)
    windows_signature(directory / installer)
    with tempfile.TemporaryDirectory() as temporary:
        for archive, executable in [(portable, "Tele2Drive Universal.exe"),
                                    (standalone, "cli-anything-tele2drive.exe")]:
            path = Path(temporary) / executable
            with zipfile.ZipFile(directory / archive) as bundle:
                matches = [entry for entry in bundle.namelist() if PurePosixPath(entry).name == executable]
                if len(matches) != 1:
                    raise RuntimeError(f"Expected one executable named {executable} in {archive}.")
                with bundle.open(matches[0]) as source, path.open("xb") as destination:
                    shutil.copyfileobj(source, destination)
            windows_signature(path)


def verify_uploaded(manifest_path, metadata_path):
    expected = {}
    for line in manifest_path.read_text(encoding="ascii").splitlines():
        digest, name = line.split("  ", maxsplit=1)
        if not re.fullmatch(r"[a-f0-9]{64}", digest, flags=re.ASCII) or name in expected:
            raise RuntimeError("The uploaded checksum manifest is malformed.")
        expected[name] = f"sha256:{digest}"
    if not expected or manifest_path.name in expected:
        raise RuntimeError("The uploaded checksum manifest has an invalid inventory.")
    expected[manifest_path.name] = f"sha256:{hashlib.sha256(manifest_path.read_bytes()).hexdigest()}"
    assets = json.loads(metadata_path.read_text(encoding="utf-8"))["assets"]
    actual = {asset["name"]: asset["digest"] for asset in assets if asset["state"] == "uploaded"}
    if len(actual) != len(assets) or actual != expected:
        raise RuntimeError("GitHub release asset names or stored SHA-256 digests do not match the manifest.")
    print(f"Verified GitHub's stored SHA-256 digests for {len(actual)} uploaded assets.")


def signing_metadata(directory):
    team = os.environ.get("APPLE_SIGNING_TEAM_ID", "")
    publisher = os.environ.get("WINDOWS_SIGNING_PUBLISHER", "")
    if not re.fullmatch(r"[A-Z0-9]{10}", team, flags=re.ASCII):
        raise RuntimeError("Set APPLE_SIGNING_TEAM_ID for a signed stable release.")
    if not publisher or publisher != publisher.strip() or len(publisher) > 200 or not publisher.isprintable():
        raise RuntimeError("Set WINDOWS_SIGNING_PUBLISHER to the expected Windows certificate publisher.")
    metadata = {"schema": 1, "macos": {"team_id": team}, "windows": {"publisher": publisher}}
    (directory / "SIGNING.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")


def manifest(directory, stable=False):
    expected = set()
    for platform in GUI_FORMATS:
        for arch in ARCHITECTURES:
            gui, cli = names(platform, arch)
            expected.update(gui + [cli])
    wheels = list(directory.glob("cli_anything_tele2drive-*-py3-none-any.whl"))
    if len(wheels) != 1:
        raise RuntimeError("Expected one architecture-independent CLI wheel")
    expected.add(wheels[0].name)
    actual = {asset.name for asset in directory.iterdir()} - {"SHA256SUMS"}
    if actual != expected:
        raise RuntimeError(f"Release inventory mismatch. Missing: {expected - actual}. Extra: {actual - expected}")
    if stable:
        if not re.fullmatch(r"\d+\.\d+\.\d+", VERSION, flags=re.ASCII):
            raise RuntimeError("Production signing metadata requires a stable package version.")
        if wheels[0].name != f"cli_anything_tele2drive-{VERSION}-py3-none-any.whl":
            raise RuntimeError("The CLI wheel version does not match the stable release.")
        signing_metadata(directory)
        expected.add("SIGNING.json")
    digests = []
    for name in sorted(expected):
        asset = directory / name
        if name != "SIGNING.json":
            verify_asset(asset)
        digest = hashlib.sha256()
        with asset.open("rb") as file:
            for block in iter(lambda: file.read(1024 * 1024), b""):
                digest.update(block)
        digests.append(f"{digest.hexdigest()}  {name}\n")
    (directory / "SHA256SUMS").write_text("".join(digests), encoding="ascii", newline="\n")
    print(f"Verified the format and recorded the SHA-256 checksum for all {len(expected)} assets")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    collect_args = commands.add_parser("collect")
    collect_args.add_argument("platform", choices=GUI_FORMATS)
    collect_args.add_argument("arch", choices=ARCHITECTURES)
    manifest_args = commands.add_parser("manifest")
    manifest_args.add_argument("directory", type=Path)
    manifest_args.add_argument("--stable", action="store_true")
    windows_args = commands.add_parser("verify-windows")
    windows_args.add_argument("directory", type=Path)
    windows_args.add_argument("arch", choices=ARCHITECTURES)
    uploads = commands.add_parser("verify-uploaded")
    uploads.add_argument("manifest", type=Path)
    uploads.add_argument("metadata", type=Path)
    options = parser.parse_args()
    if options.command == "collect":
        collect(options.platform, options.arch)
    elif options.command == "verify-windows":
        verify_windows_release(options.directory, options.arch)
    elif options.command == "verify-uploaded":
        verify_uploaded(options.manifest, options.metadata)
    else:
        manifest(options.directory, options.stable)


if __name__ == "__main__":
    main()
