"""File commands against the application's authenticated IPv4 loopback WebDAV."""

from contextlib import contextmanager, suppress
from dataclasses import dataclass
from hashlib import sha256
from http.client import HTTPConnection
import errno
import json
import os
from pathlib import Path, PureWindowsPath
import stat
from tempfile import NamedTemporaryFile
from urllib.parse import quote, unquote, urlsplit
from xml.etree import ElementTree

BLOCK_SIZE = 1024 * 1024
MAX_LISTING_BYTES = 32 * 1024 * 1024
DAV = "{DAV:}"
WINDOWS_DEVICES = {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"} | {
    prefix + number for prefix in ("COM", "LPT") for number in "123456789¹²³"
}


def remote_path(value):
    if not value.startswith("/") or "\\" in value or any(ord(char) < 32 for char in value):
        raise ValueError("Use an absolute WebDAV path such as /Photos/file.jpg with forward slashes.")
    components = value.strip("/").split("/")
    if value != "/" and any(part in ("", ".", "..") for part in components):
        raise ValueError("WebDAV paths cannot contain empty, . or .. components.")
    return value.rstrip("/") or "/"


def wire_path(value):
    return quote(remote_path(value), safe="/")


def read_file_chunks(file, size):
    remaining = size
    while remaining:
        chunk = file.read(min(remaining, BLOCK_SIZE))
        if not chunk:
            raise OSError("The source file shrank during upload.")
        remaining -= len(chunk)
        yield chunk


def validate_windows_path(value):
    text = str(value).replace("/", "\\")
    if text.startswith(("\\\\?\\", "\\\\.\\")):
        raise ValueError("Use a standard Windows drive or UNC path for the local file.")
    path = PureWindowsPath(text)
    parts = path.parts[1:] if path.anchor else path.parts
    for part in parts:
        base = part.split(".", 1)[0].rstrip(" ").upper()
        if ":" in part or base in WINDOWS_DEVICES:
            raise ValueError("Windows device names and alternate data streams are unavailable for local files.")


@dataclass(frozen=True)
class Connection:
    port: int
    token: str

    @classmethod
    def parse(cls, value):
        if not isinstance(value, dict) or not isinstance(value.get("url"), str):
            raise ValueError("Invalid WebDAV connection file.")
        url = urlsplit(value["url"])
        token = value.get("password")
        if url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port or url.username is not None:
            raise ValueError("Only HTTP WebDAV connections to 127.0.0.1 with an explicit port are supported.")
        if url.path not in ("", "/") or url.query or url.fragment:
            raise ValueError("The WebDAV connection URL must point to the loopback server root.")
        if not isinstance(token, str) or len(token) != 48 or any(char not in "0123456789abcdef" for char in token):
            raise ValueError("The WebDAV connection token has an invalid format.")
        return cls(port=url.port, token=token)

    @classmethod
    def read(cls, path):
        if os.name == "nt":
            validate_windows_path(path)
        with path.open(encoding="utf-8") as file:
            document = file.read(4097)
        if len(document) > 4096:
            raise ValueError("The WebDAV connection file is too large.")
        return cls.parse(json.loads(document))


class WebDAV:
    def __init__(self, connection):
        self.connection = connection

    @contextmanager
    def request(self, method, path, expected, *, body=None, headers=None):
        connection = HTTPConnection("127.0.0.1", self.connection.port, timeout=180)
        headers = {**(headers or {}), "Authorization": f"Bearer {self.connection.token}"}
        try:
            connection.request(method, wire_path(path), body=body, headers=headers)
            with connection.getresponse() as response:
                if response.status not in expected:
                    detail = response.read(400).decode("utf-8", errors="replace").strip()
                    if response.status == 401:
                        detail = "The connection token is invalid or expired."
                    if response.status == 412:
                        detail = "The destination already exists."
                    raise RuntimeError(f"{method} {path} failed (HTTP {response.status}). {detail}".strip())
                yield response
        finally:
            connection.close()

    def list(self, remote):
        remote = remote_path(remote)
        with self.request("PROPFIND", remote, (207,), headers={"Depth": "1"}) as response:
            xml = response.read(MAX_LISTING_BYTES + 1)
        if len(xml) > MAX_LISTING_BYTES:
            raise RuntimeError("This folder exceeds the listing size limit.")
        entries = []
        # The depth-one result begins with the requested directory itself.
        for node in ElementTree.fromstring(xml).findall(f"{DAV}response")[1:]:
            href = node.findtext(f"{DAV}href")
            prop = node.find(f"{DAV}propstat/{DAV}prop")
            if href is None or prop is None:
                continue
            path = unquote(urlsplit(href).path).rstrip("/") or "/"
            folder = prop.find(f"{DAV}resourcetype/{DAV}collection") is not None
            entries.append({
                "path": path,
                "type": "directory" if folder else "file",
                "size": None if folder else int(prop.findtext(f"{DAV}getcontentlength", "0")),
                "modified": prop.findtext(f"{DAV}getlastmodified"),
            })
        return sorted(entries, key=lambda entry: entry["path"].casefold())

    def mkdir(self, remote):
        with self.request("MKCOL", remote, (201,)):
            return {"path": remote, "created": True}

    def upload(self, local, remote, overwrite):
        if os.name == "nt":
            validate_windows_path(local)
        if not stat.S_ISREG(local.stat().st_mode):
            raise ValueError("Upload source must be a regular file.")
        if not overwrite:
            with self.request("HEAD", remote, (200, 404)) as response:
                if response.status == 200:
                    raise FileExistsError(f"The destination already exists: {remote}")
        with local.open("rb") as file:
            metadata = os.fstat(file.fileno())
            if not stat.S_ISREG(metadata.st_mode):
                raise ValueError("Upload source must be a regular file.")
            size = metadata.st_size
            headers = {"Content-Length": str(size), "Content-Type": "application/octet-stream"}
            if not overwrite:
                headers["If-None-Match"] = "*"
            with self.request("PUT", remote, (201, 204), body=read_file_chunks(file, size), headers=headers):
                pass
        with self.request("HEAD", remote, (200,)) as response:
            if response.getheader("Content-Length") != str(size):
                raise RuntimeError("Upload completed but the stored size did not match the source.")
        return {"path": remote, "size": size}

    def download(self, remote, local, overwrite):
        if os.name == "nt":
            validate_windows_path(local)
        if not overwrite and (local.exists() or local.is_symlink()):
            raise FileExistsError(f"Destination exists: {local}")
        digest = sha256()
        size = 0
        scratch = None
        try:
            with self.request("GET", remote, (200,)) as response:
                total = response.getheader("Content-Length")
                if total is None:
                    raise RuntimeError("The server did not report a download size.")
                with NamedTemporaryFile(dir=local.parent, prefix=".tele2drive-", delete=False) as file:
                    scratch = Path(file.name)
                    while chunk := response.read(BLOCK_SIZE):
                        file.write(chunk)
                        digest.update(chunk)
                        size += len(chunk)
                    file.flush()
                    os.fsync(file.fileno())
            if int(total) != size:
                raise RuntimeError(f"Incomplete download: expected {total} bytes, received {size}.")
            publish_download(scratch, local, overwrite)
        finally:
            if scratch:
                scratch.unlink(missing_ok=True)
        return {"path": str(local), "size": size, "sha256": digest.hexdigest()}

    def move_or_copy(self, method, source, destination, overwrite):
        headers = {"Destination": wire_path(destination), "Overwrite": "T" if overwrite else "F"}
        with self.request(method, source, (201, 204), headers=headers):
            return {"source": source, "destination": destination}

    def delete(self, remote):
        with self.request("DELETE", remote, (204,)):
            return {"path": remote, "deleted": True}


def publish_download(scratch, final, overwrite):
    if overwrite:
        os.replace(scratch, final)
        return
    if os.name == "nt":
        # The Windows implementation of rename fails if the target exists.
        os.rename(scratch, final)
        return
    try:
        os.link(scratch, final)
        return
    except OSError as exc:
        if exc.errno not in (errno.EPERM, errno.EACCES, errno.ENOSYS, errno.ENOTSUP, errno.EXDEV, errno.EMLINK):
            raise
    # FAT/exFAT and some network volumes cannot create hardlinks. Reserve the
    # destination exclusively, then replace the reservation with complete data.
    fd = os.open(final, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.close(fd)
        os.replace(scratch, final)
    except BaseException:
        with suppress(OSError):
            final.unlink()
        raise
