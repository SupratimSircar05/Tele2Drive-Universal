#!/usr/bin/env python3
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Install the published Tele2Drive Universal desktop app and CLI for this user."""

import argparse
from contextlib import contextmanager
import ctypes
import hashlib
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import platform
import re
import shutil
import ssl
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
import zipfile
from xml.etree import ElementTree


REPO = "SupratimSircar05/Tele2Drive-Universal"
PRODUCT = "Tele2Drive Universal"
CLI = "cli-anything-tele2drive"
SLUG = "tele2drive-universal"
RELEASES = f"https://github.com/{REPO}/releases"
VERSION = re.compile(r"v\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*)?")
TARGETS = {"Windows": ("windows", "zip", "zip"), "Darwin": ("macos", "dmg", "tar.gz"), "Linux": ("linux", "tar.gz", "tar.gz")}


def host_arch(system):
    machine = platform.machine().lower()
    if system == "Windows":
        from ctypes import wintypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        if hasattr(kernel, "IsWow64Process2"):
            kernel.GetCurrentProcess.restype = wintypes.HANDLE
            kernel.IsWow64Process2.argtypes = [
                wintypes.HANDLE, ctypes.POINTER(wintypes.USHORT), ctypes.POINTER(wintypes.USHORT),
            ]
            kernel.IsWow64Process2.restype = wintypes.BOOL
            process, native = wintypes.USHORT(), wintypes.USHORT()
            if kernel.IsWow64Process2(kernel.GetCurrentProcess(), ctypes.byref(process), ctypes.byref(native)):
                machine = {0x8664: "amd64", 0xAA64: "arm64", 0x14C: "x86"}.get(native.value, "unknown")
    elif system == "Darwin":
        probe = subprocess.run(
            ["/usr/sbin/sysctl", "-n", "hw.optional.arm64"],
            capture_output=True, text=True, check=False,
        )
        if probe.stdout.strip() == "1":
            machine = "arm64"
    arch = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}.get(machine)
    if not arch:
        raise ValueError(f"No prebuilt package for {machine}. See the source installation in the README.")
    return arch


def github_request(url, path):
    try:
        request = Request(url, headers={"User-Agent": "Tele2Drive-Universal-Installer"})
        with urlopen(request, timeout=60) as response, path.open("wb") as output:
            shutil.copyfileobj(response, output)
    except URLError as error:
        if not isinstance(error.reason, ssl.SSLCertVerificationError):
            raise
        # Try the OS curl client with its certificate store, keeping verification enabled.
        curl = shutil.which("curl.exe" if os.name == "nt" else "curl")
        if not curl:
            raise
        subprocess.run([
            curl, "--disable", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
            "--proto-redir", "=https", "--connect-timeout", "20", "--max-time", "300",
            "--user-agent", "Tele2Drive-Universal-Installer", "--output", str(path), url,
        ], check=True)


def select_release(version, directory):
    if version:
        tags = [version]
    else:
        feed = directory / "releases.atom"
        github_request(RELEASES + ".atom", feed)
        links = ElementTree.parse(feed).findall("./{*}entry/{*}link")
        prefix = RELEASES + "/tag/"
        tags = [link.get("href", "").removeprefix(prefix) for link in links if link.get("href", "").startswith(prefix)]
        tags = sorted({tag: None for tag in tags if VERSION.fullmatch(tag)}, key=lambda tag: "-" in tag)
    # GitHub's Atom feed also lists tags that have never had a published release.
    manifest = directory / "SHA256SUMS"
    for tag in tags:
        try:
            github_request(f"{RELEASES}/download/{tag}/SHA256SUMS", manifest)
        except HTTPError as error:
            if version or error.code != 404:
                raise
        else:
            return tag, manifest
    raise ValueError("No published Tele2Drive Universal release with a checksum manifest was found.")


def download_asset(tag, name, directory, expected=None):
    path = directory / name
    print(f"Downloading {name}", flush=True)
    github_request(f"{RELEASES}/download/{tag}/{name}", path)
    if expected:
        with path.open("rb") as file:
            if expected != hashlib.file_digest(file, "sha256").hexdigest():
                raise ValueError(f"Checksum verification failed for {name}.")
    return path


def extract_archive(archive, directory):
    directory.mkdir()
    if archive.suffix == ".zip":
        with zipfile.ZipFile(archive) as bundle:
            for member in bundle.infolist():
                name = member.filename
                path = PurePosixPath(name)
                if (path.is_absolute() or ".." in path.parts or "\\" in name or ":" in name
                        or any(PureWindowsPath(part).is_reserved() or part.endswith((".", " ")) for part in path.parts)):
                    raise ValueError(f"Unsafe ZIP member {name!r}.")
            bundle.extractall(directory)
    else:
        with tarfile.open(archive, "r:gz") as bundle:
            bundle.extractall(directory, filter="data")


def extract_disk_image(archive, directory, scratch):
    mountpoint = scratch / "mounted-image"
    mountpoint.mkdir()
    directory.mkdir()
    subprocess.run([
        "/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", str(mountpoint), str(archive),
    ], check=True, stdout=subprocess.DEVNULL)
    try:
        bundle = f"{PRODUCT}.app"
        subprocess.run(["/usr/bin/ditto", str(mountpoint / bundle), str(directory / bundle)], check=True)
    finally:
        subprocess.run(["/usr/bin/hdiutil", "detach", str(mountpoint)], check=True, stdout=subprocess.DEVNULL)


def app_path(system):
    return {"Windows": f"{PRODUCT}.exe", "Darwin": f"{PRODUCT}.app", "Linux": SLUG}[system]


def cli_path(system):
    return CLI + (".exe" if system == "Windows" else "")


def validate_payload(payload, system):
    gui = payload / "gui" / app_path(system)
    if system == "Darwin":
        gui = gui / "Contents" / "MacOS" / PRODUCT
    cli = payload / "cli" / cli_path(system)
    backend = cli.parent / "backend" / "src" / "cli-backend.js"
    for executable in (gui, cli):
        if not executable.is_file() or not os.access(executable, os.X_OK):
            raise ValueError(f"No executable found at {executable}.")
    if not backend.is_file():
        raise ValueError("The standalone CLI backend is missing.")


def default_prefix(system):
    home = Path.home()
    if system == "Windows":
        return Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local")) / "Programs" / PRODUCT
    if system == "Darwin":
        return home / "Library" / "Application Support" / PRODUCT / "install"
    return Path(os.environ.get("XDG_DATA_HOME") or home / ".local" / "share") / SLUG


@contextmanager
def install_lock(prefix):
    with (prefix / ".installer.lock").open("a+b") as file:
        file.seek(0)
        try:
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise OSError(f"Another installer is using {prefix}. Try again after it exits.") from error
        yield


def activate(current, staged, backup):
    try:
        if current.exists():
            current.replace(backup)
        staged.replace(current)
    except BaseException:
        if backup.exists() and not current.exists():
            backup.replace(current)
        raise


def install(prefix, system, version):
    target, gui_format, cli_format = TARGETS[system]
    arch = host_arch(system)
    prefix.mkdir(parents=True, exist_ok=True)
    current = prefix / "current"
    marker = current / ".install-id"
    with install_lock(prefix), TemporaryDirectory(prefix=".staging-", dir=prefix, ignore_cleanup_errors=True) as tmp:
        installed = marker.read_text(encoding="utf-8") if marker.is_file() else ""
        if current.is_symlink() or (current.exists() and not installed.startswith(REPO + "\n")):
            raise ValueError(f"An unrelated installation already occupies {current}. Choose another --prefix.")
        scratch = Path(tmp)
        tag, checksum_file = select_release(version, scratch)
        identity = f"{REPO}\n{tag}\n{target}-{arch}\n"
        if installed == identity:
            try:
                validate_payload(current, system)
            except ValueError:
                print("Repairing the existing installation.")
            else:
                return tag
        checksums = dict((name, digest) for digest, name in map(str.split, checksum_file.read_text().splitlines()))
        staged = scratch / "payload"
        staged.mkdir()
        for kind, extension in [("GUI", gui_format), ("CLI", cli_format)]:
            bundle_name = f"Tele2Drive-Universal-{kind}-{tag}-{target}-{arch}"
            name = f"{bundle_name}.{extension}"
            if not re.fullmatch(r"[0-9a-f]{64}", checksums.get(name, "")):
                raise ValueError(f"The release is missing a checksum for {name}.")
            archive = download_asset(tag, name, scratch, checksums[name])
            destination = staged / kind.lower()
            if extension == "dmg":
                extract_disk_image(archive, destination, scratch)
            else:
                unpacked = scratch / kind
                extract_archive(archive, unpacked)
                inner = unpacked / bundle_name
                (inner if inner.is_dir() else unpacked).replace(destination)
        validate_payload(staged, system)
        (staged / marker.name).write_text(identity, encoding="utf-8")
        activate(current, staged, scratch / "previous")
        return tag


def link_launcher(destination, target):
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.is_symlink() and destination.readlink() == target:
        return
    if destination.exists() or destination.is_symlink():
        print(f"Kept existing launcher {destination}.", file=sys.stderr)
        return
    destination.symlink_to(target, target_is_directory=target.is_dir())


def register_windows(current):
    import winreg

    cli_dir = str(current / "cli")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
        try:
            old_path, kind = winreg.QueryValueEx(key, "Path")
        except FileNotFoundError:
            old_path, kind = "", winreg.REG_EXPAND_SZ
        entries = [os.path.normcase(os.path.normpath(item.strip('"'))) for item in old_path.split(";") if item]
        if os.path.normcase(cli_dir) not in entries:
            winreg.SetValueEx(key, "Path", 0, kind, ";".join(item for item in (old_path, cli_dir) if item))
            ctypes.windll.user32.SendMessageTimeoutW(0xFFFF, 0x1A, 0, ctypes.c_wchar_p("Environment"), 2, 1000, None)

    appdata = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
    shortcut = appdata / "Microsoft" / "Windows" / "Start Menu" / "Programs" / f"{PRODUCT}.lnk"
    if not shortcut.exists():
        shortcut.parent.mkdir(parents=True, exist_ok=True)
        powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        subprocess.run([
            str(powershell), "-NoProfile", "-NonInteractive", "-Command",
            "$ErrorActionPreference='Stop'; $ws = New-Object -ComObject WScript.Shell; "
            "$link = $ws.CreateShortcut($env:T2D_INSTALL_SHORTCUT); "
            "$link.TargetPath = $env:T2D_INSTALL_GUI; $link.Save()",
        ], env={**os.environ, "T2D_INSTALL_SHORTCUT": str(shortcut),
                "T2D_INSTALL_GUI": str(current / "gui" / app_path("Windows"))}, check=True)
    print(f"Open {PRODUCT} from Start. Open a new terminal to use {CLI}.")


def register_desktop(current, system):
    if system == "Windows":
        register_windows(current)
        return
    bin_dir = Path.home() / ".local" / "bin"
    link_launcher(bin_dir / CLI, current / "cli" / CLI)
    gui = current / "gui" / app_path(system)
    if system == "Darwin":
        link_launcher(Path.home() / "Applications" / gui.name, gui)
        print(f"Open {PRODUCT} from your home Applications folder.")
    else:
        link_launcher(bin_dir / SLUG, gui)
        desktop = default_prefix(system).parent / "applications" / f"{SLUG}.desktop"
        desktop.parent.mkdir(parents=True, exist_ok=True)
        marker = "# Managed by the Tele2Drive Universal installer\n"
        if not desktop.exists() or desktop.read_text(encoding="utf-8").startswith(marker):
            escaped = str(gui).replace("\\", "\\\\\\\\").replace("%", "%%")
            for char in ('"', "`", "$"):
                escaped = escaped.replace(char, "\\\\" + char)
            desktop.write_text(
                marker + f'[Desktop Entry]\nType=Application\nName={PRODUCT}\nExec="{escaped}"\n'
                'Terminal=false\nCategories=Utility;\n',
                encoding="utf-8",
            )
        print(f"Open {PRODUCT} from your application menu.")
    if str(bin_dir) not in os.environ.get("PATH", "").split(os.pathsep):
        print(f"Add {bin_dir} to PATH to use {CLI} by name.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", metavar="TAG", help="Install a specific published release tag.")
    parser.add_argument("--prefix", type=Path, help="Install in this directory without registering launchers or PATH.")
    args = parser.parse_args()
    system = platform.system()
    try:
        if system not in TARGETS:
            raise ValueError(f"No prebuilt packages for {system}. See the source installation in the README.")
        if args.version and not VERSION.fullmatch(args.version):
            raise ValueError("Enter a release tag such as v1.0.0-beta.3.")
        prefix = (args.prefix or default_prefix(system)).expanduser().resolve()
        tag = install(prefix, system, args.version)
        current = prefix / "current"
        print(f"Installed {PRODUCT} {tag}")
        print(f"Desktop app: {current / 'gui' / app_path(system)}")
        print(f"CLI: {current / 'cli' / cli_path(system)}")
        if not args.prefix:
            try:
                register_desktop(current, system)
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                print(f"Launchers could not be registered: {error}. Use the paths above.", file=sys.stderr)
        return 0
    except (OSError, ValueError, ElementTree.ParseError, tarfile.TarError, zipfile.BadZipFile, subprocess.SubprocessError) as error:
        print(f"Install failed: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Installation interrupted.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
