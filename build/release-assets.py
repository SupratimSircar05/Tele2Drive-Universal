"""Collect exactly the supported release assets and generate their checksums."""

import argparse
import hashlib
import json
import shutil
from pathlib import Path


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


def manifest(directory):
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
    digests = []
    for name in sorted(expected):
        asset = directory / name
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
    options = parser.parse_args()
    if options.command == "collect":
        collect(options.platform, options.arch)
    else:
        manifest(options.directory)


if __name__ == "__main__":
    main()
