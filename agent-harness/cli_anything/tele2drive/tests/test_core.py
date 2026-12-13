import errno
from pathlib import Path

import pytest

from cli_anything.tele2drive.core import profile, webdav


@pytest.mark.parametrize("bad", ["file", "/folder//bad", "/../escape", "/a/./b", "/bad\x00name", "\\windows"])
def test_invalid_remote_path(bad):
    with pytest.raises(ValueError):
        webdav.remote_path(bad)


def test_wire_path_encodes_filename_delimiters():
    assert webdav.wire_path("/test #é?/%20.txt") == "/test%20%23%C3%A9%3F/%2520.txt"


@pytest.mark.parametrize("name", [r"\\.\NUL", r"\\?\GLOBALROOT\Device\HarddiskVolume1", "NUL.txt", r"C:\data\COM¹.log", "report.txt:stream"])
def test_windows_device_and_stream_paths_rejected(name):
    with pytest.raises(ValueError):
        webdav.validate_windows_path(name)


def test_windows_standard_paths_accepted():
    for name in (r"C:\Files\archive.zip", r"\\server\share\data\backup.zip", "data/file.txt"):
        webdav.validate_windows_path(name)


@pytest.mark.parametrize("url", [
    "http://example.org:1234/", "https://127.0.0.1:1234/", "http://127.0.0.1/",
    "http://user@127.0.0.1:1234/", "http://127.0.0.1:1234/index", "http://127.0.0.1:1234/?x=1",
])
def test_non_local_or_non_root_connection_rejected(url):
    with pytest.raises(ValueError):
        webdav.Connection.parse({"url": url, "password": "a" * 48})


def test_connection_requires_valid_secret():
    with pytest.raises(ValueError):
        webdav.Connection.parse({"url": "http://127.0.0.1:1234/", "password": "invalid"})
    assert webdav.Connection.parse({"url": "http://127.0.0.1:1234/", "password": "a" * 48}).port == 1234


def test_platform_profile_paths(monkeypatch, tmp_path):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "windows"))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "linux"))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    for platform, expected in (
        ("win32", tmp_path / "windows"),
        ("darwin", tmp_path / "Library" / "Application Support"),
        ("linux", tmp_path / "linux"),
    ):
        with monkeypatch.context() as context:
            context.setattr(profile.sys, "platform", platform)
            assert profile.default_profile() == expected / "Tele2Drive Universal CLI"


def test_profile_lock_excludes_second_open(tmp_path):
    with profile.lock_profile(tmp_path):
        with pytest.raises(RuntimeError, match="profile is busy"):
            with profile.lock_profile(tmp_path):
                pytest.fail("Concurrent profile access allowed")
    with profile.lock_profile(tmp_path):
        assert (tmp_path / ".lock").exists()


def test_publish_fallback_no_overwrite(monkeypatch, tmp_path):
    def unsupported(*_):
        raise OSError(errno.ENOTSUP, "Hardlink unavailable")
    monkeypatch.setattr(webdav.os, "link", unsupported)

    source, destination = tmp_path / "temporary", tmp_path / "download"
    source.write_bytes(b"received")
    destination.write_bytes(b"existing")
    with pytest.raises(FileExistsError):
        webdav.publish_download(source, destination, overwrite=False)
    assert destination.read_bytes() == b"existing"
    destination.unlink()
    webdav.publish_download(source, destination, overwrite=False)
    assert destination.read_bytes() == b"received"
