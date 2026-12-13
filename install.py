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
import json
import ntpath
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import platform
import plistlib
import re
import shlex
import shutil
import ssl
import stat
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import uuid
import zipfile
from xml.etree import ElementTree


REPO = "SupratimSircar05/Tele2Drive-Universal"
PRODUCT = "Tele2Drive Universal"
CLI = "cli-anything-tele2drive"
SLUG = "tele2drive-universal"
RELEASES = f"https://github.com/{REPO}/releases"
VERSION = re.compile(r"v\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*)?")
TARGETS = {"Windows": ("windows", "zip", "zip"), "Darwin": ("macos", "dmg", "tar.gz"), "Linux": ("linux", "tar.gz", "tar.gz")}


def require_https(url):
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username is not None:
        raise ValueError("The download URL must use HTTPS without credentials.")


class HTTPSRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, location):
        require_https(location)
        return super().redirect_request(request, response, code, message, headers, location)


DOWNLOAD_OPENER = build_opener(HTTPSRedirectHandler())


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
    require_https(url)
    try:
        request = Request(url, headers={"User-Agent": "Tele2Drive-Universal-Installer"})
        with DOWNLOAD_OPENER.open(request, timeout=60) as response, path.open("wb") as output:
            shutil.copyfileobj(response, output)
    except URLError as error:
        if not isinstance(error.reason, ssl.SSLCertVerificationError):
            raise
        # Try the OS curl client with its certificate store, keeping verification enabled.
        curl = shutil.which("curl.exe" if os.name == "nt" else "curl")
        if not curl:
            raise
        transfer = subprocess.run([
            curl, "--disable", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
            "--proto-redir", "=https", "--connect-timeout", "20", "--max-time", "300",
            "--user-agent", "Tele2Drive-Universal-Installer", "--output", str(path),
            "--write-out", "%{http_code}", url,
        ], capture_output=True, text=True, check=False)
        if transfer.returncode:
            status = transfer.stdout.strip()
            if re.fullmatch(r"[45]\d\d", status):
                raise HTTPError(url, int(status), transfer.stderr.strip(), None, None) from error
            raise OSError(f"Could not download {url}: {transfer.stderr.strip()}") from error


def release_order(tag):
    core, _, prerelease = tag[1:].partition("-")
    numbers = tuple(map(int, core.split(".")))
    identifiers = tuple((0, int(part)) if part.isdecimal() else (1, part)
                        for part in prerelease.split(".") if part)
    return numbers, not prerelease, identifiers


def select_release(version, directory, installed=""):
    if version:
        tags = [version]
    else:
        feed = directory / "releases.atom"
        github_request(RELEASES + ".atom", feed)
        links = ElementTree.parse(feed).findall("./{*}entry/{*}link")
        prefix = RELEASES + "/tag/"
        tags = [link.get("href", "").removeprefix(prefix) for link in links if link.get("href", "").startswith(prefix)]
        tags = {tag for tag in tags if VERSION.fullmatch(tag)}
        if VERSION.fullmatch(installed):
            # Keep default updates on the stable channel once the user has a stable release.
            tags.add(installed)
            tags = {tag for tag in tags if release_order(tag) >= release_order(installed)
                    and ("-" in installed or "-" not in tag)}
        tags = sorted(tags, key=lambda tag: ("-" not in tag, release_order(tag)), reverse=True)
    # GitHub's Atom feed also lists tags that have never had a published release.
    manifest = directory / "SHA256SUMS"
    for tag in tags:
        try:
            github_request(f"{RELEASES}/download/{tag}/SHA256SUMS", manifest)
        except HTTPError as error:
            if version or error.code != 404:
                raise
            error.close()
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
                        or any(reserved_zip_part(part) for part in path.parts)):
                    raise ValueError(f"Unsafe ZIP member {name!r}.")
            bundle.extractall(directory)
    else:
        with tarfile.open(archive, "r:gz") as bundle:
            bundle.extractall(directory, filter="data")


def reserved_zip_part(part):
    if hasattr(ntpath, "isreserved"):
        return ntpath.isreserved(part)
    return PureWindowsPath(part).is_reserved() or part.endswith((".", " "))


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


def validate_component(directory, kind, system):
    if not directory.is_dir() or directory.is_symlink() or directory.is_junction():
        raise ValueError(f"Invalid {kind.upper()} program directory: {directory}")
    if kind == "gui":
        gui = directory / app_path(system)
        resources = directory / "resources"
        if system == "Darwin":
            resources = gui / "Contents" / "Resources"
            gui = gui / "Contents" / "MacOS" / PRODUCT
        executable, required = gui, resources / "app.asar"
    else:
        executable = directory / cli_path(system)
        required = directory / "backend" / "src" / "cli-backend.js"
        node = directory / "backend" / ("node.exe" if system == "Windows" else "node")
        if not node.is_file() or not os.access(node, os.X_OK):
            raise ValueError(f"The installed CLI runtime is missing at {node}.")
    if not executable.is_file() or not os.access(executable, os.X_OK) or not required.is_file():
        raise ValueError(f"The installed {kind.upper()} is incomplete at {directory}.")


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


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def read_json(path):
    if not path.exists():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def atomic_write(path, text):
    with TemporaryDirectory(prefix=".write-", dir=path.parent, ignore_cleanup_errors=True) as tmp:
        staged = Path(tmp) / "new"
        with staged.open("w", encoding="utf-8", newline="\n") as file:
            file.write(text)
            file.flush()
            os.fsync(file.fileno())
        staged.replace(path)


def file_inventory(root):
    """Describe only program entries. Treat links and Windows junctions as leaves."""
    entries = {}
    for directory, children, files in os.walk(root, followlinks=False):
        for name in children[:] + files:
            candidate = Path(directory) / name
            relative = candidate.relative_to(root).as_posix()
            if candidate.is_symlink() or candidate.is_junction():
                if name in children:
                    children.remove(name)
                entries[relative] = ["link", str(candidate.readlink())]
            elif candidate.is_dir():
                entries[relative] = ["dir"]
            elif candidate.is_file():
                mode = candidate.stat().st_mode & 0o111 if os.name != "nt" else 0
                entries[relative] = ["file", mode, sha256(candidate)]
            else:
                entries[relative] = ["special"]
    return entries


def read_checksums(path):
    result = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        parts = line.split(maxsplit=1)
        if len(parts) == 2 and re.fullmatch(r"[0-9a-f]{64}", parts[0]):
            filename = parts[1].lstrip("*")
            if filename in result:
                raise ValueError(f"The release contains multiple checksums for {filename}.")
            result[filename] = parts[0]
    return result


def release_signers(tag, checksums, scratch):
    if "-" in tag:
        return None
    expected = checksums.get("SIGNING.json")
    if not expected:
        raise ValueError("The stable release is missing its signing information.")
    metadata = read_json(download_asset(tag, "SIGNING.json", scratch, expected))
    try:
        team_id = metadata["macos"]["team_id"]
        publisher = metadata["windows"]["publisher"]
        if (metadata["schema"] != 1 or not re.fullmatch(r"[A-Z0-9]{10}", team_id)
                or not isinstance(publisher, str) or not publisher.strip()
                or len(publisher) > 512 or not publisher.isprintable()):
            raise ValueError("The stable release has invalid signing information.")
    except (KeyError, TypeError) as error:
        raise ValueError("The stable release has invalid signing information.") from error
    return team_id, publisher


def verify_stable_program(directory, kind, system, signers):
    if not signers or system == "Linux":
        return
    team_id, publisher = signers
    program = directory / (app_path(system) if kind == "gui" else cli_path(system))
    if system == "Darwin":
        developer_id = (
            'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists '
            f'and certificate leaf[subject.OU] = "{team_id}"'
        )
        subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", "-R",
                        developer_id, str(program)], check=True, timeout=90)
        if kind == "gui":
            subprocess.run(["/usr/sbin/spctl", "--assess", "--type", "execute", str(program)],
                           check=True, timeout=90)
        return

    powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    subprocess.run([
        str(powershell), "-NoProfile", "-NonInteractive", "-Command",
        "$ErrorActionPreference='Stop'; "
        "$sig=Get-AuthenticodeSignature -LiteralPath $env:T2D_SIGNED_PROGRAM; "
        "if ($sig.Status -ne 'Valid' -or -not $sig.SignerCertificate -or -not $sig.TimeStamperCertificate) "
        "{ throw 'The program does not have a valid timestamped Authenticode signature.' }; "
        "$publisher=$sig.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false); "
        "if ($publisher -cne $env:T2D_EXPECTED_PUBLISHER) { throw 'The signing publisher does not match the release.' }",
    ], env={**os.environ, "T2D_SIGNED_PROGRAM": str(program),
            "T2D_EXPECTED_PUBLISHER": publisher}, check=True, timeout=90)


def ensure_program_directory(directory):
    if directory.is_symlink() or directory.is_junction():
        raise ValueError(f"Move the linked program directory at {directory} to a separate location before updating.")
    if directory.exists() and not directory.is_dir():
        raise ValueError(f"An unrelated file occupies {directory}.")


def protect_data(directory, installed, baseline):
    protected_names = {"profile.json", "chave-local.bin", "indice.json", "indice-base.json", "registro.log"}
    for relative in installed:
        name = PurePosixPath(relative).name
        if (name in protected_names or
                relative not in baseline and name not in {".DS_Store", "Thumbs.db", "desktop.ini"}):
            raise ValueError(f"Found data or an untracked file at {directory / relative}. "
                             "Keep custom data outside the program directory before replacing it. "
                             "This directory was left untouched.")


def program_changes(current, previous, target, tag, system, formats, checksums, scratch):
    changes = {}
    components = {}
    signers = release_signers(tag, checksums, scratch)
    for kind, extension in formats.items():
        bundle_name = f"Tele2Drive-Universal-{kind.upper()}-{tag}-{target}"
        asset = f"{bundle_name}.{extension}"
        expected = checksums.get(asset)
        if not expected:
            raise ValueError(f"The release is missing a checksum for {asset}.")
        location = current / kind
        ensure_program_directory(location)
        record = previous.get(kind, {})
        files = file_inventory(location) if location.exists() else {}
        try:
            validate_component(location, kind, system)
            if record.get("asset") == expected and record.get("files") and all(
                files.get(name) == entry for name, entry in record["files"].items()
            ):
                components[kind] = record
                print(f"{kind.upper()} is up to date.")
                continue
        except ValueError:
            pass
        archive = download_asset(tag, asset, scratch, expected)
        destination = scratch / f"new-{kind}"
        if extension == "dmg":
            extract_disk_image(archive, destination, scratch)
        else:
            unpacked = scratch / f"unpacked-{kind}"
            extract_archive(archive, unpacked)
            inner = unpacked / bundle_name
            (inner if inner.is_dir() else unpacked).replace(destination)
        validate_component(destination, kind, system)
        verify_stable_program(destination, kind, system, signers)
        inventory = file_inventory(destination)
        protect_data(location, files, record.get("files") or inventory)
        changes[kind] = destination
        components[kind] = {"asset": expected, "files": inventory}
    return changes, components


def recover_program_update(current, transaction):
    owner = transaction / ".owner"
    if owner.is_symlink():
        raise ValueError(f"An unrelated directory occupies {transaction}. It was left untouched.")
    if transaction.exists() and not owner.is_file():
        if not any(transaction.iterdir()):
            transaction.rmdir()
            return
        raise ValueError(f"An unrelated directory occupies {transaction}. It was left untouched.")
    if owner.is_file() and owner.read_text(encoding="utf-8") != REPO:
        raise ValueError(f"An unrelated directory occupies {transaction}. It was left untouched.")
    journal = transaction / "journal.json"
    if not journal.is_file():
        # New program directories can be staged here before anything is moved.
        if transaction.exists():
            shutil.rmtree(transaction)
        return
    pending = read_json(journal)
    state = read_json(current / ".install-state.json")
    if state.get("generation") != pending["generation"]:
        print("Recovering the previous program files after an interrupted update.")
        for kind, had_previous in reversed(pending["components"].items()):
            if kind not in {"gui", "cli"}:
                raise ValueError("The update record contains an unknown program component.")
            saved = transaction / f"old-{kind}"
            target = current / kind
            incoming = transaction / f"new-{kind}"
            if saved.exists() or not had_previous and not incoming.exists():
                if target.exists():
                    target.replace(transaction / f"incomplete-{kind}")
                if saved.exists():
                    saved.replace(target)
        marker = current / ".install-id"
        if pending["marker"]:
            atomic_write(marker, pending["marker"])
        else:
            marker.unlink(missing_ok=True)
    shutil.rmtree(transaction)


def apply_program_changes(current, transaction, changes, state, identity, previous_identity):
    if not changes:
        if identity != previous_identity:
            atomic_write(current / ".install-id", identity)
        return
    transaction.mkdir()
    current.mkdir(exist_ok=True)
    try:
        (transaction / ".owner").write_text(REPO, encoding="utf-8")
        current_state = {"generation": uuid.uuid4().hex, **state}
        journal = {
            "generation": current_state["generation"],
            "components": {kind: (current / kind).exists() for kind in changes},
            "marker": previous_identity,
        }
        for kind, directory in changes.items():
            directory.replace(transaction / f"new-{kind}")
        atomic_write(transaction / "journal.json", json.dumps(journal))
        for kind in changes:
            target = current / kind
            if target.exists():
                target.replace(transaction / f"old-{kind}")
            (transaction / f"new-{kind}").replace(target)
        atomic_write(current / ".install-id", identity)
        atomic_write(current / ".install-state.json", json.dumps(current_state, separators=(",", ":")))
    except BaseException:
        recover_program_update(current, transaction)
        raise
    try:
        shutil.rmtree(transaction)
    except OSError as error:
        print(f"Installed successfully. The next run can clear old program copies at {transaction}: {error}",
              file=sys.stderr)


def install_programs(prefix, system, version, arch, scratch):
    target, gui_format, cli_format = TARGETS[system]
    target = f"{target}-{arch}"
    current = prefix / "current"
    transaction = prefix / ".program-update"
    ensure_program_directory(current)
    ensure_program_directory(transaction)
    recover_program_update(current, transaction)
    marker = current / ".install-id"
    installed = marker.read_text(encoding="utf-8") if marker.is_file() else ""
    if current.exists() and any(current.iterdir()) and not installed.startswith(REPO + "\n"):
        raise ValueError(f"An unrelated installation already occupies {current}. Choose another --prefix.")
    installed_parts = installed.splitlines()
    installed_tag = installed_parts[1] if len(installed_parts) >= 2 else ""
    tag, checksum_file = select_release(version, scratch, installed_tag)
    identity = f"{REPO}\n{tag}\n{target}\n"
    state = read_json(current / ".install-state.json")
    gui_profile = os.environ.get("TELE2DRIVE_GUI_PROFILE")
    if installed != identity and gui_profile and Path(gui_profile).expanduser().resolve().is_relative_to(current):
        raise ValueError("The configured GUI profile is inside the program directory. "
                         "This installation was left untouched.")
    if installed == identity and not state:
        try:
            for kind in ("gui", "cli"):
                validate_component(current / kind, kind, system)
        except ValueError:
            print("Repairing the existing installation.")
        else:
            print("GUI and CLI are up to date.")
            return tag
    changes, components = program_changes(
        current, state.get("components", {}), target, tag, system,
        {"gui": gui_format, "cli": cli_format}, read_checksums(checksum_file), scratch,
    )
    if changes and program_in_use(current, system):
        raise ValueError("Close Tele2Drive Universal and stop any running Tele2Drive CLI commands, then rerun the installer. "
                         "No program files were replaced.")
    apply_program_changes(current, transaction, changes, {"components": components}, identity, installed)
    return tag


def program_in_use(directory, system):
    if not directory.exists():
        return False
    if system == "Linux":
        for process in Path("/proc").glob("[0-9]*"):
            try:
                if Path(os.readlink(process / "exe")).is_relative_to(directory):
                    return True
            except OSError:
                pass
        return False
    if system == "Windows":
        return windows_program_in_use(directory)
    probe = subprocess.run(["/bin/ps", "-ax", "-o", "comm="],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           check=True, timeout=30)
    return any(Path(line.strip()).is_relative_to(directory) for line in probe.stdout.splitlines() if line.strip())


def windows_program_in_use(directory):
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    enum = kernel.K32EnumProcesses
    enum.argtypes = [ctypes.POINTER(wintypes.DWORD), wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    enum.restype = wintypes.BOOL
    open_process = kernel.OpenProcess
    open_process.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    open_process.restype = wintypes.HANDLE
    image_name = kernel.QueryFullProcessImageNameW
    image_name.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    image_name.restype = wintypes.BOOL
    close = kernel.CloseHandle
    close.argtypes = [wintypes.HANDLE]
    close.restype = wintypes.BOOL

    count = 1024
    used = wintypes.DWORD()
    while True:
        ids = (wintypes.DWORD * count)()
        if not enum(ids, ctypes.sizeof(ids), ctypes.byref(used)):
            raise ctypes.WinError(ctypes.get_last_error())
        if used.value < ctypes.sizeof(ids):
            break
        count *= 2
    image = ctypes.create_unicode_buffer(32768)
    for pid in ids[:used.value // ctypes.sizeof(wintypes.DWORD)]:
        if not pid:
            continue
        process = open_process(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not process:
            continue
        try:
            size = wintypes.DWORD(len(image))
            if image_name(process, 0, image, ctypes.byref(size)) and Path(image.value).is_relative_to(directory):
                return True
        finally:
            close(process)
    return False


def external_rclone(path, system, machine, minimum, tool):
    if not path or not Path(path).is_absolute() or Path(path).name.lower() != tool or not Path(path).is_file():
        return None
    binary = Path(path)
    if system == "Darwin" and any(part == "Cellar" for part in binary.resolve().parts):
        return None  # Homebrew's build does not provide the macFUSE mount command.
    try:
        info = subprocess.check_output([str(binary), "version"], text=True, timeout=10)
        match = re.match(r"^rclone (v\d+\.\d+\.\d+)(?:\s|$)", info)
        architecture = re.search(r"^\s*- os/arch:\s*(\S+)", info, flags=re.M)
        if not match or not architecture or architecture.group(1) != machine:
            return None
        version = match.group(1)
        if tuple(map(int, version[1:].split("."))) < tuple(map(int, minimum[1:].split("."))):
            return None
        help_text = subprocess.check_output([str(binary), "mount", "--help"], text=True,
                                            stderr=subprocess.PIPE, timeout=10)
        return version if "rclone mount" in help_text else None
    except (OSError, subprocess.SubprocessError):
        return None


def ensure_rclone(prefix, system, arch, scratch):
    tool = "rclone.exe" if system == "Windows" else "rclone"
    target = {"Windows": "windows", "Darwin": "osx", "Linux": "linux"}[system]
    machine = "amd64" if arch == "x64" else arch
    override = os.environ.get("TELE2DRIVE_RCLONE")
    if override and Path(override).is_absolute() and os.access(override, os.X_OK) and Path(override).is_file():
        print("Using the rclone set by TELE2DRIVE_RCLONE.")
        return
    release = scratch / "rclone-version.txt"
    base = "https://downloads.rclone.org"
    directory = prefix / "deps" / "rclone"
    managed = directory / tool
    receipt = directory / "receipt.json"
    ensure_program_directory(directory.parent)
    ensure_program_directory(directory)
    record = read_json(receipt)
    verified = (
        managed.is_file() and not managed.is_symlink() and os.access(managed, os.X_OK)
        and record.get("platform") == f"{target}-{machine}" and record.get("sha256") == sha256(managed)
    )
    try:
        github_request(f"{base}/version.txt", release)
    except OSError:
        if not verified:
            raise
        print("Keeping the verified rclone already installed. The rclone update check is temporarily unavailable.")
        return
    match = re.fullmatch(r"rclone (v\d+\.\d+\.\d+)", release.read_text(encoding="ascii").strip())
    if not match:
        raise ValueError("The rclone project returned an invalid version.")
    version = match.group(1)
    if verified and record.get("version") == version:
        print(f"rclone {version} is up to date.")
        return
    if not managed.exists():
        for candidate in dict.fromkeys((record.get("external_path"), shutil.which(tool))):
            if installed := external_rclone(candidate, system, machine, version, tool):
                selected = {"external_path": str(candidate), "version": installed, "platform": f"{target}-{machine}"}
                directory.mkdir(parents=True, exist_ok=True)
                if selected != record:
                    atomic_write(receipt, json.dumps(selected))
                print(f"Using the existing compatible rclone {installed} at {candidate}.")
                return
    if managed.exists() and not record:
        raise ValueError(f"An unrelated rclone binary occupies {managed}. It was left untouched.")
    url = f"{base}/{version}"
    name = f"rclone-{version}-{target}-{machine}"
    checksum = scratch / "rclone-SHA256SUMS"
    archive = scratch / f"{name}.zip"
    github_request(f"{url}/SHA256SUMS", checksum)
    digest = read_checksums(checksum).get(archive.name)
    if not digest:
        raise ValueError("The rclone release is missing a SHA-256 for this architecture.")
    print(f"Downloading rclone {version} for {target}-{machine}", flush=True)
    github_request(f"{url}/{archive.name}", archive)
    if sha256(archive) != digest:
        raise ValueError("rclone package checksum verification failed.")
    binary = scratch / tool
    with zipfile.ZipFile(archive) as bundle, bundle.open(f"{name}/{tool}") as source, binary.open("xb") as output:
        shutil.copyfileobj(source, output)
    binary.chmod(0o755)
    reported = subprocess.check_output([str(binary), "version"], text=True, timeout=15).splitlines()
    if not reported or reported[0] != f"rclone {version}":
        raise ValueError("The verified rclone binary reported an unexpected version.")
    directory.mkdir(parents=True, exist_ok=True)
    digest = sha256(binary)
    binary.replace(managed)
    atomic_write(receipt, json.dumps({"version": version, "sha256": digest, "platform": f"{target}-{machine}"}))
    print(f"Configured rclone {version} at {managed}.")


_WINFSP_ASSET = "winfsp-2.2.26323.msi"
_WINFSP_URL = f"https://github.com/winfsp/winfsp/releases/download/v2.2/{_WINFSP_ASSET}"
_WINFSP_SHA256 = "36ce01f9eedbbe6842b7fb4bedc79d7d4f71983e8aceb6877b46a07b331c7e19"
_WINFSP_ARCH = {"x64": ("x64", 0x8664), "arm64": ("a64", 0xAA64)}
_SYSTEM_COMMAND_PATH = "/usr/sbin:/usr/bin:/sbin:/bin"
_FUSE_DEVICE = Path("/dev/fuse")


def _windows_system_binary(*parts):
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    get_directory = kernel.GetWindowsDirectoryW
    get_directory.argtypes = [wintypes.LPWSTR, wintypes.UINT]
    get_directory.restype = wintypes.UINT
    buffer = ctypes.create_unicode_buffer(32768)
    size = get_directory(buffer, len(buffer))
    if not 0 < size < len(buffer):
        raise OSError("Windows could not locate its system directory.")
    directory = Path(buffer.value)
    for system in ("Sysnative", "System32"):
        executable = directory.joinpath(system, *parts)
        if executable.is_file():
            return executable
    raise OSError(f"Windows system tool {parts[-1]} was not found.")


def _native_windows_pe(file, machine):
    try:
        with file.open("rb") as image:
            if image.read(2) != b"MZ":
                return False
            image.seek(0x3C)
            offset = int.from_bytes(image.read(4), "little")
            if not 0x40 <= offset <= 1024 * 1024:
                return False
            image.seek(offset)
            return image.read(4) == b"PE\0\0" and int.from_bytes(image.read(2), "little") == machine
    except OSError:
        return False


def _winfsp_bin_directories():
    import winreg

    folders = []
    # WinFsp documents the 32-bit registry view on both x64 and ARM64.
    for view in (winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY):
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WinFsp", 0, winreg.KEY_READ | view) as key:
                for value in ("SxsDir", "InstallDir"):
                    try:
                        folder, _ = winreg.QueryValueEx(key, value)
                        directory = Path(os.path.expandvars(folder))
                        if directory.is_absolute():
                            folders.append(directory / "bin")
                    except (FileNotFoundError, TypeError):
                        continue
        except FileNotFoundError:
            continue
    # Legacy WinFsp installations have a flat bin directory.
    for name in ("ProgramFiles(x86)", "ProgramW6432", "ProgramFiles"):
        if root := os.environ.get(name):
            directory = Path(root)
            if directory.is_absolute():
                folders.append(directory / "WinFsp" / "bin")
    return dict.fromkeys(folders)


def _winfsp_runtime(arch):
    suffix, machine = _WINFSP_ARCH[arch]
    for folder in _winfsp_bin_directories():
        library = folder / f"winfsp-{suffix}.dll"
        if _native_windows_pe(library, machine):
            return folder, machine, suffix
    return None


def _winfsp_runtime_status(runtime):
    folder, machine, suffix = runtime
    tool = folder / f"fsptool-{suffix}.exe"
    if not _native_windows_pe(tool, machine):
        return "WinFsp is present. Its native fsptool utility was unavailable for a driver readiness check."
    # This is the same normal, unprivileged driver startup that a mount requests.
    probe = subprocess.run(
        [str(tool), "load"], capture_output=True, text=True, errors="replace", timeout=30, check=False,
    )
    if probe.returncode:
        return (
            f"WinFsp is installed but Windows did not load its filesystem driver (exit {probe.returncode}). "
            "Restart Windows, then check the WinFsp installation or your administrator's driver policy."
        )
    return None


def ensure_windows_driver(scratch, arch):
    """Install missing WinFsp or return the remaining native mount status."""
    if arch not in _WINFSP_ARCH:
        raise ValueError(f"No WinFsp driver installer is configured for {arch}.")
    if existing := _winfsp_runtime(arch):
        return _winfsp_runtime_status(existing)

    msi = scratch / _WINFSP_ASSET
    print(f"Downloading WinFsp {_WINFSP_ASSET.removeprefix('winfsp-').removesuffix('.msi')}", flush=True)
    github_request(_WINFSP_URL, msi)
    with msi.open("rb") as package:
        digest = hashlib.file_digest(package, "sha256").hexdigest()
    if digest != _WINFSP_SHA256:
        raise ValueError("WinFsp MSI did not match the pinned upstream SHA-256.")

    powershell = _windows_system_binary("WindowsPowerShell", "v1.0", "powershell.exe")
    msiexec = _windows_system_binary("msiexec.exe")
    print("Verifying WinFsp's Windows signature. Approve the Windows prompt to install the driver.", flush=True)
    script = r"""
$ErrorActionPreference = 'Stop'
$signature = Get-AuthenticodeSignature -LiteralPath $env:T2D_WINFSP_PACKAGE
if ($signature.Status -ne 'Valid') {
    Write-Error ('WinFsp MSI Authenticode verification failed: ' + $signature.Status)
    exit 1
}
$package = '"' + $env:T2D_WINFSP_PACKAGE + '"'
try {
    $installer = Start-Process -FilePath $env:T2D_WINFSP_MSIEXEC -Verb RunAs -Wait -PassThru `
        -ArgumentList @('/i', $package, '/passive', '/norestart')
    exit $installer.ExitCode
} catch {
    $exception = $_.Exception
    while ($exception) {
        if ($exception -is [System.ComponentModel.Win32Exception]) {
            exit $exception.NativeErrorCode
        }
        $exception = $exception.InnerException
    }
    Write-Error $_
    exit 1
}
"""
    env = {**os.environ, "T2D_WINFSP_PACKAGE": str(msi), "T2D_WINFSP_MSIEXEC": str(msiexec)}
    installer = subprocess.run(
        [str(powershell), "-NoProfile", "-NonInteractive", "-Command", script], env=env, check=False,
    )
    if installer.returncode in (1641, 3010):
        return "WinFsp is installed. Restart Windows to finish enabling native mounts."
    if installer.returncode == 1223:
        raise PermissionError("Windows elevation for WinFsp was cancelled.")
    if installer.returncode:
        raise OSError(f"WinFsp driver installation failed with Windows exit code {installer.returncode}.")
    if installed := _winfsp_runtime(arch):
        return _winfsp_runtime_status(installed)
    raise OSError("Windows reported a successful WinFsp installation, but its native runtime was not found.")


def _linux_system_command(name):
    return shutil.which(name, path=_SYSTEM_COMMAND_PATH)


def _linux_os_ids():
    for path in (Path("/etc/os-release"), Path("/usr/lib/os-release")):
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except FileNotFoundError:
            continue
        values = {}
        for line in lines:
            key, separator, value = line.partition("=")
            if separator and key in ("ID", "ID_LIKE"):
                values[key] = " ".join(shlex.split(value, comments=True)).lower()
        return (values.get("ID", ""), *values.get("ID_LIKE", "").split())
    return ()


def _linux_fuse_install_command(ids):
    """Select the distro's own package manager and a narrow fuse3 install."""
    rules = (
        ({"debian", "ubuntu"}, "apt-get", ("install", "-y", "--no-install-recommends", "--no-remove", "fuse3")),
        ({"fedora", "rhel", "centos", "rocky", "almalinux"}, "dnf", ("install", "-y", "--setopt=install_weak_deps=False", "fuse3")),
        ({"arch", "manjaro"}, "pacman", ("-S", "--needed", "--noconfirm", "fuse3")),
        ({"suse", "opensuse", "opensuse-leap", "opensuse-tumbleweed", "sles"}, "zypper", ("--non-interactive", "install", "--no-recommends", "fuse3")),
        ({"alpine"}, "apk", ("add", "--no-cache", "fuse3")),
    )
    for distro in ids:
        for families, manager, arguments in rules:
            if distro in families and (executable := _linux_system_command(manager)):
                return (executable, *arguments)
    return None


def _linux_fuse_device_status():
    try:
        if not stat.S_ISCHR(_FUSE_DEVICE.stat().st_mode):
            return "The Linux host did not expose /dev/fuse as a FUSE character device."
        device = os.open(_FUSE_DEVICE, os.O_RDWR | os.O_CLOEXEC)
    except FileNotFoundError:
        return "The Linux kernel did not expose /dev/fuse. Enable FUSE in the host kernel or container configuration."
    except PermissionError:
        return "The Linux host denied access to /dev/fuse. The host administrator must allow FUSE for this user."
    except OSError as error:
        return f"The Linux host could not open /dev/fuse ({error.strerror or error}). Check its FUSE configuration."
    os.close(device)
    return None


def ensure_linux_driver(scratch, arch):
    """Keep a compatible helper or install FUSE3; then probe kernel access."""
    helper = _linux_system_command("fusermount3") or _linux_system_command("fusermount")
    if not helper:
        if Path("/run/ostree-booted").exists():
            return "This immutable Linux host needs FUSE3 in its system image before native mounts can be used."
        if not _FUSE_DEVICE.exists() and any(Path(marker).exists() for marker in ("/.dockerenv", "/run/.containerenv")):
            return "This container has no /dev/fuse. Enable FUSE in the host and expose the device to the container."
        command = _linux_fuse_install_command(_linux_os_ids())
        if not command:
            return "This Linux distribution's package manager could not be selected. Install its FUSE3 helper package to enable native mounting."
        if os.geteuid() != 0:
            sudo = _linux_system_command("sudo")
            if not sudo:
                raise PermissionError("Installing Linux FUSE3 needs an administrator or sudo.")
            command = (sudo, "--", *command)
        print("Installing the Linux FUSE3 driver helper from the distribution packages.", flush=True)
        install = subprocess.run(command, check=False)
        if install.returncode:
            raise OSError(f"The Linux FUSE3 package install failed with exit code {install.returncode}.")
        helper = _linux_system_command("fusermount3")
        if not helper:
            raise OSError("The package manager reported success, but the Linux fusermount3 helper was not found.")

    version = subprocess.run([helper, "-V"], capture_output=True, text=True, errors="replace", timeout=15, check=False)
    if version.returncode or not re.search(r"\b[23]\.\d", version.stdout + version.stderr):
        raise OSError("The Linux mount helper could not report a compatible FUSE version.")
    return _linux_fuse_device_status()


MACFUSE_VERSION = (5, 5, 0)
MACFUSE_ASSET = "macfuse-5.5.0.dmg"
MACFUSE_SHA256 = "92c21ef2db4199bcf5bddc8e6efb57b23ecb9715f74ab38cba2c77ab226d3830"
MACFUSE_RELEASE = "https://github.com/macfuse/macfuse/releases/download/macfuse-5.5.0"
MACFUSE_SIGNER = "Developer ID Installer: Benjamin Fleischer (3T5GSNBU6W)"
MACFUSE_RECEIPT = "io.macfuse.installer.components.core"
MACFUSE_FS = Path("/Library/Filesystems/macfuse.fs")
MACFUSE_APP = MACFUSE_FS / "Contents/Resources/macfuse.app"
MACFUSE_LOCAL_EXTENSION = "io.macfuse.app.fsmodule.macfuse-local"
MACFUSE_LOCAL_PLIST = MACFUSE_APP / f"Contents/Extensions/{MACFUSE_LOCAL_EXTENSION}.appex/Contents/Info.plist"
MACFUSE_LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"


def macfuse_version_tuple(value):
    match = re.match(r"^(\d+)\.(\d+)(?:\.(\d+))?", str(value or ""))
    return tuple(int(part or 0) for part in match.groups()) if match else (0, 0, 0)


def macfuse_plist(path):
    try:
        with path.open("rb") as file:
            return plistlib.load(file)
    except (OSError, ValueError, plistlib.InvalidFileException):
        return {}


def installed_macfuse_version():
    info = macfuse_plist(MACFUSE_FS / "Contents/Info.plist")
    helper = MACFUSE_FS / "Contents/Resources/mount_macfuse"
    if info.get("CFBundleIdentifier") == "io.macfuse.filesystems.fs.macfuse" and os.access(helper, os.X_OK):
        return macfuse_version_tuple(info.get("CFBundleShortVersionString") or info.get("CFBundleVersion"))
    return (0, 0, 0)


def macfuse_receipt_version():
    receipt = subprocess.run(
        ["/usr/sbin/pkgutil", "--pkg-info-plist", MACFUSE_RECEIPT],
        capture_output=True, check=False, timeout=15,
    )
    if receipt.returncode:
        return (0, 0, 0)
    return macfuse_version_tuple(plistlib.loads(receipt.stdout).get("pkg-version"))


def macfuse_fskit_registered():
    match = subprocess.run(
        ["/usr/bin/pluginkit", "-m", "-vv", "-i", MACFUSE_LOCAL_EXTENSION],
        capture_output=True, text=True, check=False, timeout=15,
    )
    return not match.returncode and f"Parent Bundle = {MACFUSE_APP}" in {
        line.strip() for line in match.stdout.splitlines()
    }


def configure_macfuse_fskit():
    if macfuse_plist(MACFUSE_LOCAL_PLIST).get("CFBundleIdentifier") != MACFUSE_LOCAL_EXTENSION:
        return "macFUSE is installed, but its local FSKit extension is missing. Repair macFUSE before mounting."
    if os.geteuid() == 0:
        return "macFUSE is installed. Run Tele2Drive as your signed-in macOS user so FSKit can register and activate."
    # macFUSE versions before 5.6 can need explicit LaunchServices registration
    # in the signed-in user's context. Registration does not verify FSKit approval.
    if not macfuse_fskit_registered():
        subprocess.run(
            [MACFUSE_LSREGISTER, "-f", str(MACFUSE_APP)],
            capture_output=True, text=True, check=False, timeout=30,
        )
    return (
        "macFUSE is installed. If mounting requests approval, open System Settings > General > "
        "Login Items & Extensions. Under Extensions > By Category, click the information button next to "
        "File System Extensions, turn on macFUSE and macFUSE (local), and click Done. Then retry the mount."
    )


def install_verified_macfuse(scratch):
    dmg = scratch / MACFUSE_ASSET
    print("Downloading the official macFUSE 5.5.0 installer.", flush=True)
    github_request(f"{MACFUSE_RELEASE}/{MACFUSE_ASSET}", dmg)
    with dmg.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    if digest != MACFUSE_SHA256:
        raise ValueError("Checksum verification failed for the official macFUSE disk image.")

    mountpoint = scratch / "mounted-macfuse"
    mountpoint.mkdir()
    subprocess.run([
        "/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint",
        str(mountpoint), str(dmg),
    ], check=True, stdout=subprocess.DEVNULL, timeout=60)
    try:
        package = mountpoint / "Install macFUSE.pkg"
        if not package.is_file() or package.is_symlink():
            raise ValueError("The verified macFUSE image is missing its installer package.")
        signature = subprocess.run(
            ["/usr/sbin/pkgutil", "--check-signature", str(package)],
            capture_output=True, text=True, check=True, timeout=60,
        )
        assessment = subprocess.run(
            ["/usr/sbin/spctl", "--assess", "--type", "install", "-vv", str(package)],
            capture_output=True, text=True, check=True, timeout=60,
        )
        if MACFUSE_SIGNER not in signature.stdout or MACFUSE_SIGNER not in assessment.stdout + assessment.stderr:
            raise ValueError("macOS did not verify the expected macFUSE Installer identity.")
        print("Installing verified macFUSE. macOS may request your administrator password.", flush=True)
        command = ["/usr/sbin/installer", "-pkg", str(package), "-target", "/"]
        subprocess.run((["/usr/bin/sudo"] if os.geteuid() else []) + command, check=True)
    finally:
        subprocess.run(["/usr/bin/hdiutil", "detach", str(mountpoint)], check=True,
                       stdout=subprocess.DEVNULL, timeout=60)


def ensure_macos_driver(scratch, arch):
    """Install or validate macFUSE and return any remaining macOS user action."""
    macos = macfuse_version_tuple(subprocess.check_output(
        ["/usr/bin/sw_vers", "-productVersion"], text=True, timeout=10,
    ).strip())
    if arch not in {"arm64", "x64"} or macos < (12, 0, 0):
        raise ValueError("The bundled macFUSE installer supports Intel or Apple silicon on macOS 12 or later.")
    current = installed_macfuse_version()
    if current < MACFUSE_VERSION:
        if macfuse_receipt_version() > MACFUSE_VERSION:
            raise ValueError("A newer macFUSE receipt already exists. Repair that macFUSE installation before mounting.")
        active_mounts = subprocess.check_output(
            ["/sbin/mount", "-t", "macfuse,macfuse-local,osxfuse"], text=True, timeout=15,
        )
        if active_mounts.strip():
            return "Unmount active macFUSE volumes and rerun the installer to safely update the driver."
        install_verified_macfuse(scratch)
        current = installed_macfuse_version()
        if current != MACFUSE_VERSION or macfuse_receipt_version() != MACFUSE_VERSION:
            raise ValueError("The macFUSE installer exited without a matching filesystem bundle and installer receipt.")
    if macos >= (15, 4, 0):
        return configure_macfuse_fskit()

    loaded = subprocess.run(
        ["/usr/bin/kmutil", "showloaded", "--list-only"], capture_output=True, text=True, check=False, timeout=20,
    )
    version = ".".join(map(str, current))
    if not loaded.returncode and any(
        "io.macfuse.filesystems.macfuse." in line and f"({version})" in line for line in loaded.stdout.splitlines()
    ):
        return None
    instructions = (
        "macFUSE is installed. For kernel-backed mounting, follow any macOS prompt to allow macFUSE "
        "in Privacy & Security and restart if prompted."
    )
    if arch == "arm64":
        instructions += " Apple silicon may first require allowing third-party kernel extensions in Startup Security Utility."
    return instructions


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
    mount_options = parser.add_mutually_exclusive_group()
    mount_options.add_argument("--skip-mount-tools", action="store_true", help="Install GUI and CLI without mount tools.")
    mount_options.add_argument("--with-system-driver", action="store_true", help="Allow system driver setup with a custom --prefix.")
    args = parser.parse_args()
    system = platform.system()
    try:
        if system not in TARGETS:
            raise ValueError(f"No prebuilt packages for {system}. See the source installation in the README.")
        if args.version and not VERSION.fullmatch(args.version):
            raise ValueError("Enter a release tag such as v1.0.0-beta.3.")
        prefix = (args.prefix or default_prefix(system)).expanduser().resolve()
        prefix.mkdir(parents=True, exist_ok=True)
        arch = host_arch(system)
        mount_error = False
        with install_lock(prefix), TemporaryDirectory(prefix=".staging-", dir=prefix, ignore_cleanup_errors=True) as tmp:
            scratch = Path(tmp)
            tag = install_programs(prefix, system, args.version, arch, scratch)
            current = prefix / "current"
            print(f"Installed {PRODUCT} {tag}")
            try:
                if not args.skip_mount_tools:
                    ensure_rclone(prefix, system, arch, scratch)
                    if not args.prefix or args.with_system_driver:
                        driver = {"Windows": ensure_windows_driver, "Darwin": ensure_macos_driver,
                                  "Linux": ensure_linux_driver}[system]
                        pending = driver(scratch, arch)
                        print(f"Mount setup: {pending}" if pending else "Mount dependencies are ready.")
                    else:
                        print("Isolated install: add --with-system-driver to set up the system mount driver.")
            except (OSError, ValueError, zipfile.BadZipFile, subprocess.SubprocessError) as error:
                mount_error = True
                print(f"Mount setup did not finish: {error}. Run this installer again to retry.", file=sys.stderr)
        print(f"Desktop app: {current / 'gui' / app_path(system)}")
        print(f"CLI: {current / 'cli' / cli_path(system)}")
        if not args.prefix:
            try:
                register_desktop(current, system)
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                print(f"Launchers could not be registered: {error}. Use the paths above.", file=sys.stderr)
        return 1 if mount_error else 0
    except (OSError, ValueError, ElementTree.ParseError, tarfile.TarError, zipfile.BadZipFile, subprocess.SubprocessError) as error:
        print(f"Install failed: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Installation interrupted.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
