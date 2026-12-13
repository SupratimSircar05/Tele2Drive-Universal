"""Platform profile location and local command serialization."""

from contextlib import contextmanager
import os
from pathlib import Path
import sys


def default_profile():
    home = Path.home()
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local")
    elif sys.platform == "darwin":
        base = home / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or home / ".local" / "share")
    return base / "Tele2Drive Universal CLI"


@contextmanager
def lock_profile(profile):
    """Hold the OS lock while the backend reads and writes the profile."""
    profile.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (profile / ".lock").open("a+b") as file:
        if os.name == "nt":
            import msvcrt

            file.seek(0)
            try:
                msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError as exc:
                raise RuntimeError("The CLI profile is busy. Stop the running command or use --connection.") from exc
        else:
            import fcntl

            try:
                fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise RuntimeError("The CLI profile is busy. Stop the running command or use --connection.") from exc
        yield
