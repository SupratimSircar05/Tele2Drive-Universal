"""Discover and call the repository's Node backend through private pipes."""

from contextlib import suppress
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys


class BackendError(RuntimeError):
    """The backend rejected an operation or could not be reached."""


def find_backend():
    configured = os.environ.get("TELE2DRIVE_BACKEND")
    if configured:
        directories = [Path(configured).expanduser()]
    else:
        installed = Path(sys.executable).resolve().parent
        directories = [installed / "backend", *Path(__file__).resolve().parents]
    node_name = "node.exe" if os.name == "nt" else "node"
    for directory in directories:
        script = directory / "src" / "cli-backend.js"
        if not script.is_file():
            continue
        embedded_node = directory / node_name
        node = str(embedded_node.resolve()) if embedded_node.is_file() else shutil.which(node_name)
        if not node:
            raise BackendError("Install Node.js 22 or use a standalone CLI archive.")
        return node, str(script.resolve())
    raise BackendError("Tele2Drive backend unavailable. Install the standalone CLI or set TELE2DRIVE_BACKEND to your source checkout.")


class Backend:
    """One engine for the lifetime of a command or interactive authentication."""

    def __init__(self, directory, password, *, background=False):
        self.profile = directory
        self.password = password
        self.background = background
        self.process = None

    def __enter__(self):
        env = os.environ.copy()
        for name in ("T2D_PROFILE_PASSWORD", "T2D_BACKUP_PASSWORD", "T2D_API_HASH", "TELEDISCO_API_HASH", "TELEDISCO_API_ID", "NODE_OPTIONS"):
            env.pop(name, None)
        if getattr(sys, "frozen", False) and sys.platform.startswith("linux"):
            original = env.pop("LD_LIBRARY_PATH_ORIG", None)
            if original is None:
                env.pop("LD_LIBRARY_PATH", None)
            else:
                env["LD_LIBRARY_PATH"] = original
        process_group = (
            {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
            if os.name == "nt"
            else {"start_new_session": True}
        )
        try:
            self.process = subprocess.Popen(
                find_backend(),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                encoding="utf-8",
                env=env,
                **process_group,
            )
            self.state = self.call("init", directory=str(self.profile), password=self.password, background=self.background)
        except BaseException:
            self.close()
            raise
        finally:
            self.password = None
        return self

    def call(self, op, *, on_progress=None, **arguments):
        request = {"op": op, **arguments}
        if on_progress is not None:
            request["progress"] = True
        try:
            self.process.stdin.write(json.dumps(request) + "\n")
            self.process.stdin.flush()
            while True:
                response = json.loads(self.process.stdout.readline())
                if response.get("event") != "progress":
                    break
                if on_progress is not None:
                    on_progress(response["data"])
        except (OSError, ValueError) as exc:
            raise BackendError("Tele2Drive backend stopped or returned an invalid response. Check that Node.js 22 and the production npm dependencies are installed.") from exc
        if not response.get("ok"):
            raise BackendError(response.get("error") or "Tele2Drive backend error.")
        return response["data"]

    def close(self):
        process = self.process
        if process is None:
            return
        self.process = None
        try:
            if process.stdin and not process.stdin.closed:
                with suppress(OSError):
                    process.stdin.write('{"op":"shutdown"}\n')
                    process.stdin.flush()
                with suppress(OSError):
                    process.stdin.close()
            process.stdin = None
            try:
                # Node can still be writing the cancellation reply. Drain its
                # stdout while waiting, including when Windows uses async pipes.
                process.communicate(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.communicate(timeout=5)
        finally:
            process.stdout.close()

    def __exit__(self, *_):
        self.close()
