"""Build and smoke-test a standalone CLI archive for the current host."""

import argparse
import hashlib
import importlib.metadata
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path

from packaging.version import Version


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
CLI = "cli-anything-tele2drive"
NODE_DIST = "https://nodejs.org/dist"


def run(*args, **kwargs):
    return subprocess.run(args, check=True, text=True, **kwargs)


def download(url, destination):
    with urllib.request.urlopen(url, timeout=60) as response, destination.open("wb") as file:
        shutil.copyfileobj(response, file)


def bundle_node(node_version, node_platform, node_arch, directory):
    tag = f"v{node_version}"
    platform_name = "win" if node_platform == "win32" else node_platform
    prefix = f"node-{tag}-{platform_name}-{node_arch}"
    suffix = "zip" if node_platform == "win32" else "tar.xz"
    archive_name = f"{prefix}.{suffix}"
    base_url = f"{NODE_DIST}/{tag}"

    with tempfile.TemporaryDirectory() as temporary:
        archive = Path(temporary) / archive_name
        checksums = Path(temporary) / "SHASUMS256.txt"
        download(f"{base_url}/SHASUMS256.txt", checksums)
        download(f"{base_url}/{archive_name}", archive)
        expected = dict(
            (name, digest) for digest, name in
            (line.split() for line in checksums.read_text().splitlines())
        )[archive_name]
        with archive.open("rb") as file:
            actual = hashlib.file_digest(file, "sha256").hexdigest()
        if actual != expected:
            raise RuntimeError(f"Node.js checksum mismatch for {archive_name}")

        if node_platform == "win32":
            executable = directory / "node.exe"
            with zipfile.ZipFile(archive) as bundle:
                executable.write_bytes(bundle.read(f"{prefix}/node.exe"))
                (directory / "LICENSE-Node.txt").write_bytes(bundle.read(f"{prefix}/LICENSE"))
        else:
            executable = directory / "node"
            with tarfile.open(archive, "r:xz") as bundle:
                for source, destination in [
                    (f"{prefix}/bin/node", executable),
                    (f"{prefix}/LICENSE", directory / "LICENSE-Node.txt"),
                ]:
                    member = bundle.extractfile(source)
                    if member is None:
                        raise RuntimeError(f"Missing packaged Node.js file {source}")
                    with member, destination.open("wb") as output:
                        shutil.copyfileobj(member, output)
            executable.chmod(0o755)

    if run(str(executable), "--version", capture_output=True).stdout.strip() != tag:
        raise RuntimeError("Bundled Node.js did not report the requested version")


def copy_licenses(target):
    for filename in ("LICENSE", "LICENCA.txt"):
        shutil.copy2(ROOT / filename, target / filename)
    for notice in (ROOT / "vendor").glob("LICENSE*"):
        shutil.copy2(notice, target / notice.name)
    shutil.copy2(ROOT / "agent-harness" / "LICENSE-CLI-Anything.txt", target)
    for package in ("click", "prompt-toolkit", "wcwidth"):
        dependency = importlib.metadata.distribution(package)
        for relative in dependency.files or []:
            filename = relative.name.lower()
            if filename.startswith(("license", "copying", "notice")):
                source = dependency.locate_file(relative)
                shutil.copy2(source, target / f"{package}-{relative.name}")
    python_license = target / "LICENSE-Python.txt"
    local_license = Path(sys.base_prefix) / "LICENSE.txt"
    if local_license.is_file():
        shutil.copy2(local_license, python_license)
    else:
        version = platform.python_version()
        download(f"https://raw.githubusercontent.com/python/cpython/v{version}/LICENSE", python_license)


def smoke(executable, expected_version):
    actual = run(str(executable), "--version", capture_output=True).stdout.strip()
    if actual != f"Tele2Drive Universal CLI, version {expected_version}":
        raise RuntimeError(f"Standalone CLI version differs from the package version {expected_version}.")
    with tempfile.TemporaryDirectory() as temporary:
        env = os.environ.copy()
        env.pop("TELE2DRIVE_BACKEND", None)
        env["T2D_PROFILE_PASSWORD"] = "synthetic packaging smoke password"
        env["T2D_API_HASH"] = "1234567890abcdef1234567890abcdef"
        command = [str(executable), "--json", "--profile", temporary]
        run(*command, "auth", "configure", "123456", cwd=temporary, env=env, capture_output=True)
        status = run(*command, "auth", "status", cwd=temporary, env=env, capture_output=True)
        result = json.loads(status.stdout)
        data = result.get("data", {})
        if not result.get("ok") or data.get("savedLogin") is not False or data.get("status") != "disconnected":
            raise RuntimeError(f"Unexpected response from packaged backend: {result}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--node-version", default="24.24.0")
    parser.add_argument("--production-signing", action="store_true")
    options = parser.parse_args()

    node = shutil.which("node")
    npm = shutil.which("npm")
    if not node or not npm:
        raise RuntimeError("Install Node.js and npm before packaging the CLI")
    node_platform, arch = run(
        node, "-p", '[process.platform, process.arch].join(" ")', capture_output=True
    ).stdout.strip().split()
    target = {"win32": "windows", "darwin": "macos", "linux": "linux"}[node_platform]
    python_arch = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(
        platform.machine().lower()
    )
    if arch != python_arch:
        raise RuntimeError(f"Node.js architecture {arch} differs from Python architecture {python_arch}")

    version = json.loads((ROOT / "package.json").read_text())["version"]
    expected_version = str(Version(version))
    install_version = importlib.metadata.version(CLI)
    if install_version != expected_version:
        raise RuntimeError(f"The installed CLI is {install_version}, expected {expected_version}. Reinstall ./agent-harness.")
    signing_arguments = []
    if options.production_signing and node_platform == "darwin":
        signing_arguments = ["--codesign-identity", os.environ["RELEASE_MAC_IDENTITY"]]
    elif options.production_signing and node_platform != "win32":
        raise RuntimeError("Native CLI signing is supported on Windows and macOS. Linux uses release provenance.")
    bundle_name = f"Tele2Drive-Universal-CLI-v{version}-{target}-{arch}"
    work = DIST / "cli-work"
    release = DIST / "release"
    work.mkdir(parents=True, exist_ok=True)
    release.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(dir=work) as temporary:
        temporary = Path(temporary)
        bundle = temporary / bundle_name
        run(
            sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--onefile",
            "--name", CLI, "--collect-data", "cli_anything.tele2drive", "--copy-metadata", CLI,
            *signing_arguments,
            "--distpath", str(bundle), "--workpath", str(temporary / "pyinstaller"),
            "--specpath", str(temporary),
            str(ROOT / "agent-harness" / "cli_anything" / "tele2drive" / "__main__.py"),
            cwd=ROOT,
        )
        backend = bundle / "backend"
        backend.mkdir()
        shutil.copytree(ROOT / "src", backend / "src", ignore=shutil.ignore_patterns("*.dat", "__pycache__"))
        for filename in ("package.json", "package-lock.json"):
            shutil.copy2(ROOT / filename, backend / filename)
        npm_command = [npm]
        if node_platform == "win32":
            npm_cli = Path(npm).resolve().parent / "node_modules" / "npm" / "bin" / "npm-cli.js"
            npm_command = [node, str(npm_cli)]
        run(*npm_command, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", cwd=backend)
        bundle_node(options.node_version, node_platform, arch, backend)
        copy_licenses(bundle)
        shutil.copy2(ROOT / "agent-harness" / "cli_anything" / "tele2drive" / "README.md", bundle / "README.md")

        launch = bundle / (CLI + (".exe" if node_platform == "win32" else ""))
        if options.production_signing:
            if node_platform == "darwin":
                from release_macos_signing import sign_cli

                sign_cli(bundle, launch, temporary)
            else:
                run("pwsh", "-NoProfile", "-NonInteractive", "-File", str(ROOT / "build" / "sign-windows.ps1"),
                    "-Artifact", str(launch))
        smoke(launch, expected_version)
        archive_format = "zip" if node_platform == "win32" else "gztar"
        archive_path = shutil.make_archive(
            str(release / bundle_name), archive_format, root_dir=temporary, base_dir=bundle_name
        )
        print(f"Standalone CLI smoke passed. Created {archive_path}")


if __name__ == "__main__":
    main()
