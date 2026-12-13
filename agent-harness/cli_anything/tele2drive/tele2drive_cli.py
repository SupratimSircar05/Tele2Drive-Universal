"""Click entry point for Tele2Drive Universal."""

from contextlib import contextmanager
from dataclasses import dataclass
from http.client import HTTPException
from importlib.metadata import PackageNotFoundError, version
import json
import os
from pathlib import Path
import shlex
import signal
import sys
import time
import unicodedata
from xml.etree.ElementTree import ParseError

import click

from cli_anything.tele2drive.core.profile import default_profile, lock_profile
from cli_anything.tele2drive.core.webdav import Connection, WebDAV, remote_path, validate_windows_path
from cli_anything.tele2drive.utils.repl_skin import ReplSkin
from cli_anything.tele2drive.utils.tele2drive_backend import Backend, BackendError, find_backend

try:
    VERSION = version("cli-anything-tele2drive")
except PackageNotFoundError:
    VERSION = Path(__file__).with_name("VERSION").read_text(encoding="utf-8").strip()


@dataclass
class Options:
    profile: Path
    connection: Path | None
    json: bool


def emit(options, data):
    if options.json:
        click.echo(json.dumps({"ok": True, "data": data}, ensure_ascii=True, separators=(",", ":")))
        return
    if isinstance(data, list):
        if not data:
            click.echo("No entries.")
        for entry in data:
            if "path" in entry:
                kind = "DIR" if entry["type"] == "directory" else f"{entry['size']:,} B"
                click.echo(f"{kind:>12}  {json.dumps(entry['path'], ensure_ascii=False)}")
            else:
                click.echo(json.dumps(entry, ensure_ascii=False))
        return
    click.echo(json.dumps(data, ensure_ascii=False, indent=2))


def prompt_secret(message, *, env=None, confirm=False):
    value = os.environ.get(env) if env else None
    if value:
        return value
    if not sys.stdin.isatty():
        hint = f"Set {env} or use a terminal." if env else "Use a terminal."
        raise click.ClickException(f"{message} is required. {hint}")
    return click.prompt(message, hide_input=True, confirmation_prompt=confirm, err=True)


@contextmanager
def profile_backend(options, *, connect=False, background=False, creating=False):
    if options.connection:
        raise click.UsageError("--connection applies to file operations. Use a CLI profile for this command.")
    with lock_profile(options.profile):
        profile_exists = (options.profile / "profile.json").is_file()
        if not profile_exists and not creating:
            raise click.ClickException("No CLI profile found. Run auth configure first.")
        password = prompt_secret("Profile password", env="T2D_PROFILE_PASSWORD", confirm=creating and not profile_exists)
        if creating and not profile_exists and len(password) < 12:
            raise click.ClickException("Use at least 12 characters for a new profile password.")
        with Backend(options.profile, password, background=background) as backend:
            if connect:
                backend.call("connect")
            yield backend


@contextmanager
def drive(options, *, mutate=False):
    if options.connection:
        yield WebDAV(Connection.read(options.connection))
        return
    with profile_backend(options, connect=True) as backend:
        yield WebDAV(Connection.parse(backend.call("connection")))
        if mutate:
            backend.call("backup")


def preview(options, dry_run, operation, **arguments):
    if dry_run:
        emit(options, {"dryRun": True, "operation": operation, **arguments})
    return dry_run


def data_path(value, *, root=True):
    result = remote_path(value)
    if result == "/" and not root:
        raise click.UsageError("Choose a path below the drive root.")
    return result



def preserve_repl_paths(line):
    if os.name != "nt":
        return shlex.split(line)
    parser = shlex.shlex(line, posix=True)
    parser.whitespace_split = True
    parser.commenters = ""
    parser.escape = ""
    return list(parser)


@click.group(invoke_without_command=True)
@click.version_option(VERSION, prog_name="Tele2Drive Universal CLI")
@click.option("--profile", type=click.Path(path_type=Path, file_okay=False), help="Use a separate local CLI profile.")
@click.option("--connection", type=click.Path(path_type=Path, dir_okay=False), help="Use an active loopback connection file for file commands.")
@click.option("--json", "json_mode", is_flag=True, help="Print one machine-readable JSON response.")
@click.pass_context
def cli(ctx, profile, connection, json_mode):
    """Manage a Telegram-backed drive from a terminal."""
    ctx.obj = Options((profile or default_profile()).expanduser().resolve(), connection, json_mode)
    if ctx.invoked_subcommand is None:
        ctx.invoke(repl)


@cli.command()
@click.pass_obj
def status(options):
    """Show the local profile and backend availability."""
    try:
        _, backend = find_backend()
    except BackendError:
        backend = None
    emit(options, {
        "profile": str(options.profile),
        "configured": (options.profile / "profile.json").is_file(),
        "backend": backend,
    })


@cli.group()
def auth():
    """Configure and sign in to Telegram."""


@auth.command()
@click.argument("api_id")
@click.option("--dry-run", is_flag=True, help="Show the operation without saving credentials.")
@click.pass_obj
def configure(options, api_id, dry_run):
    """Save the api_id and prompted api_hash from my.telegram.org."""
    if preview(options, dry_run, "configure", apiId=api_id):
        return
    api_hash = prompt_secret("Telegram api_hash", env="T2D_API_HASH")
    with profile_backend(options, creating=True) as backend:
        emit(options, backend.call("configure", apiId=api_id, apiHash=api_hash))


@auth.command()
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def login(options, dry_run):
    """Sign in with a phone number, Telegram code and optional 2FA."""
    if preview(options, dry_run, "login"):
        return
    if not sys.stdin.isatty():
        raise click.ClickException("Auth login requires a terminal for Telegram verification.")
    with profile_backend(options) as backend:
        if not backend.state["apiId"]:
            raise click.ClickException("Configure your Telegram API credentials first.")
        phone = click.prompt("International phone number", err=True)
        delivery = backend.call("send-code", phone=phone)
        if delivery.get("viaApp"):
            click.echo("Telegram sent the code to your signed-in device.", err=True)
        result = backend.call("sign-in", code=prompt_secret("Telegram verification code"))
        if result["needPassword"]:
            backend.call("two-factor", password=prompt_secret("Telegram two-step verification password"))
        emit(options, backend.call("status"))


@auth.command("status")
@click.option("--connect", is_flag=True, help="Check the saved login with Telegram.")
@click.pass_obj
def auth_status(options, connect):
    """Inspect the encrypted profile."""
    if not (options.profile / "profile.json").is_file() and not connect:
        emit(options, {"status": "unconfigured", "savedLogin": False})
        return
    with profile_backend(options, connect=connect) as backend:
        emit(options, backend.call("status"))


@auth.command()
@click.option("--yes", is_flag=True, help="Sign out without prompting.")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def logout(options, yes, dry_run):
    """Sign out and clear this CLI profile's saved Telegram login."""
    if preview(options, dry_run, "logout"):
        return
    if not yes:
        if not sys.stdin.isatty():
            raise click.UsageError("Logout requires --yes without a terminal.")
        click.confirm("Sign out and clear the saved login and local index?", abort=True, err=True)
    with profile_backend(options) as backend:
        emit(options, backend.call("logout"))


@cli.command("ls")
@click.argument("remote", default="/")
@click.pass_obj
def list_entries(options, remote):
    """List the drive root or a folder."""
    remote = data_path(remote)
    with drive(options) as client:
        emit(options, client.list(remote))


@cli.command()
@click.argument("remote")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def mkdir(options, remote, dry_run):
    """Create a drive folder."""
    remote = data_path(remote, root=False)
    if preview(options, dry_run, "mkdir", path=remote):
        return
    with drive(options, mutate=True) as client:
        result = client.mkdir(remote)
    emit(options, result)


@cli.command()
@click.argument("local", type=click.Path(path_type=Path, dir_okay=False, exists=True))
@click.argument("remote")
@click.option("--overwrite", is_flag=True, help="Replace an existing remote file.")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def upload(options, local, remote, overwrite, dry_run):
    """Upload a local file to an explicit path in the drive."""
    remote = data_path(remote, root=False)
    if preview(options, dry_run, "upload", local=str(local), remote=remote, overwrite=overwrite):
        return
    with drive(options, mutate=True) as client:
        result = client.upload(local, remote, overwrite)
    emit(options, result)


@cli.command()
@click.argument("remote")
@click.argument("local", type=click.Path(path_type=Path, dir_okay=False))
@click.option("--overwrite", is_flag=True, help="Replace an existing local file.")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def download(options, remote, local, overwrite, dry_run):
    """Download a drive file and report its SHA-256."""
    remote = data_path(remote, root=False)
    if preview(options, dry_run, "download", remote=remote, local=str(local), overwrite=overwrite):
        return
    with drive(options) as client:
        emit(options, client.download(remote, local, overwrite))


def move_or_copy_command(name, method):
    @cli.command(name)
    @click.argument("source")
    @click.argument("destination")
    @click.option("--overwrite", is_flag=True, help="Replace an existing remote destination.")
    @click.option("--dry-run", is_flag=True)
    @click.pass_obj
    def command(options, source, destination, overwrite, dry_run):
        """Copy or move a path within the drive."""
        source = data_path(source, root=False)
        destination = data_path(destination, root=False)
        if source == destination:
            raise click.UsageError("Source and destination are identical.")
        if preview(options, dry_run, name, source=source, destination=destination, overwrite=overwrite):
            return
        with drive(options, mutate=True) as client:
            result = client.move_or_copy(method, source, destination, overwrite)
        emit(options, result)


move_or_copy_command("cp", "COPY")
move_or_copy_command("mv", "MOVE")


@cli.command("rm")
@click.argument("remote")
@click.option("--yes", is_flag=True, help="Confirm deletion, including folder contents.")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def remove(options, remote, yes, dry_run):
    """Delete a file or a folder and its contents."""
    remote = data_path(remote, root=False)
    if preview(options, dry_run, "rm", path=remote):
        return
    if not yes:
        if not sys.stdin.isatty():
            raise click.UsageError("Deletion requires --yes without a terminal.")
        click.confirm(f"Delete {remote!r} and any contents?", abort=True, err=True)
    with drive(options, mutate=True) as client:
        result = client.delete(remote)
    emit(options, result)


@cli.group("backup")
def backup_commands():
    """Store encrypted file backups and existing OS image backups."""


def backup_password(*, creating):
    password = prompt_secret("Backup passphrase", env="T2D_BACKUP_PASSWORD", confirm=creating)
    password = unicodedata.normalize("NFC", password)
    if len(password) < 12 or len(password.encode("utf-8")) > 1024:
        raise click.ClickException("Use a backup passphrase with at least 12 characters and at most 1024 UTF-8 bytes.")
    return password


def backup_progress(progress):
    verb = "Uploaded" if progress["phase"] == "uploading" else "Downloaded"
    click.echo(f"{verb} {progress['bytes']:,} bytes of encrypted backup", err=True)


def backup_request(options, operation, *, creating, **arguments):
    if options.connection:
        raise click.UsageError("Backup commands require a CLI profile. Omit --connection.")
    with profile_backend(options) as backend:
        password = backup_password(creating=creating)
        backend.call("connect")
        on_progress = backup_progress if not options.json else None
        result = backend.call(operation, on_progress=on_progress, passphrase=password, **arguments)
    emit(options, result)


def backup_source(options, source, remote, dry_run, kind):
    source = source.expanduser().absolute()
    if os.name == "nt":
        validate_windows_path(source)
    if source.is_symlink() or not (source.is_file() or source.is_dir()):
        raise click.UsageError("Choose an existing regular file or directory as the backup source.")
    remote = data_path(remote, root=False)
    if preview(options, dry_run, f"backup {kind}", source=str(source), remote=remote):
        return
    backup_request(options, "backup-create", creating=True, kind=kind, source=str(source), remote=remote)


@backup_commands.command("files")
@click.argument("source", type=click.Path(path_type=Path))
@click.argument("remote")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def backup_files(options, source, remote, dry_run):
    """Encrypt and back up a file or directory."""
    backup_source(options, source, remote, dry_run, "files")


@backup_commands.command("image")
@click.argument("source", type=click.Path(path_type=Path))
@click.argument("remote")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def backup_image(options, source, remote, dry_run):
    """Back up an existing OS-generated image file or native backup set."""
    backup_source(options, source, remote, dry_run, "image")


@backup_commands.command("restore")
@click.argument("remote")
@click.argument("destination", type=click.Path(path_type=Path))
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def backup_restore(options, remote, destination, dry_run):
    """Restore an encrypted backup into a new directory."""
    destination = destination.expanduser().absolute()
    if os.name == "nt":
        validate_windows_path(destination)
    if destination.exists() or destination.is_symlink() or not destination.parent.is_dir():
        raise click.UsageError("Choose a new destination directory under an existing directory.")
    remote = data_path(remote, root=False)
    if preview(options, dry_run, "backup restore", remote=remote, destination=str(destination)):
        return
    backup_request(options, "backup-restore", creating=False, remote=remote, destination=str(destination))


@cli.group()
def sync():
    """Manage Telegram conversations and the remote drive index."""


@sync.command()
@click.pass_obj
def conversations(options):
    """List eligible Telegram conversations and their sync keys."""
    with profile_backend(options, connect=True) as backend:
        emit(options, backend.call("conversations"))


@sync.command()
@click.argument("key")
@click.option("--selected/--unselected", default=True, help="Select or deselect this conversation.")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def select(options, key, selected, dry_run):
    """Set sync membership for an exact conversation key."""
    if preview(options, dry_run, "select", key=key, selected=selected):
        return
    with profile_backend(options, connect=True) as backend:
        result = backend.call("select", key=key, selected=selected)
        backend.call("backup")
    emit(options, result)


@sync.command()
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def run(options, dry_run):
    """Sync selected conversations and channel folders."""
    if preview(options, dry_run, "sync"):
        return
    with profile_backend(options, connect=True) as backend:
        result = backend.call("sync")
        backend.call("backup")
    emit(options, result)


@sync.command()
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def backup(options, dry_run):
    """Save the local drive index to Telegram."""
    if preview(options, dry_run, "backup"):
        return
    with profile_backend(options, connect=True) as backend:
        emit(options, backend.call("backup"))


@cli.command("cache")
@click.argument("mode", type=click.Choice(("direct", "disk")))
@click.option("--size", type=click.IntRange(1, 500), help="Maximum rclone disk cache size in GiB.")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def cache_settings(options, mode, size, dry_run):
    """Set the cache policy used by the next filesystem mount."""
    if preview(options, dry_run, "cache", mode=mode, size=size):
        return
    with profile_backend(options) as backend:
        emit(options, backend.call("cache", mode=mode, size=size))


@cli.command()
@click.argument("mode", type=click.Choice(("on", "off", "unlock")))
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def encrypt(options, mode, dry_run):
    """Control encryption for future uploads or unlock existing files."""
    if preview(options, dry_run, "encrypt", mode=mode):
        return
    with profile_backend(options, connect=True) as backend:
        password = prompt_secret("File encryption password", confirm=mode == "on") if mode != "off" else None
        result = backend.call("encrypt", mode=mode, password=password)
        if mode == "on":
            backend.call("backup")
    emit(options, result)


def write_connection(file, connection):
    if os.name == "nt":
        validate_windows_path(file)
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            json.dump(connection, output)
    except BaseException:
        file.unlink(missing_ok=True)
        raise


def foreground(options, target=None, descriptor=None, *, mount=False):
    with profile_backend(options, connect=True, background=True) as backend:
        if mount:
            state = backend.call("mount", target=target)
        connection = backend.call("connection")
        if descriptor:
            write_connection(descriptor, connection)
        try:
            data = {"url": connection["url"], "connectionFile": str(descriptor) if descriptor else None}
            if mount:
                data["mounted"] = state["mounted"]
            emit(options, data)
            try:
                while True:
                    time.sleep(1)
                    state = backend.call("status")
                    if mount and not state["mounted"]:
                        raise BackendError("The filesystem unmounted unexpectedly.")
            except KeyboardInterrupt:
                pass
        finally:
            if descriptor:
                descriptor.unlink(missing_ok=True)


@cli.command()
@click.option("--connection-file", type=click.Path(path_type=Path, dir_okay=False), help="Write the local connection descriptor here.")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def serve(options, connection_file, dry_run):
    """Start loopback WebDAV and keep it running until interrupted."""
    descriptor = (connection_file or options.profile / f"webdav-{os.getpid()}.json").expanduser().absolute()
    if preview(options, dry_run, "serve", connectionFile=str(descriptor)):
        return
    foreground(options, descriptor=descriptor)


@cli.command()
@click.argument("target", required=False)
@click.option("--connection-file", type=click.Path(path_type=Path, dir_okay=False), help="Also write a loopback connection descriptor.")
@click.option("--dry-run", is_flag=True)
@click.pass_obj
def mount(options, target, connection_file, dry_run):
    """Mount a Windows drive letter or a macOS/Linux directory until interrupted."""
    descriptor = connection_file.expanduser().absolute() if connection_file else None
    if preview(options, dry_run, "mount", target=target, connectionFile=str(descriptor) if descriptor else None):
        return
    foreground(options, target, descriptor, mount=True)


@cli.command()
@click.pass_obj
def repl(options):
    """Run an interactive shell using this profile."""
    if not sys.stdin.isatty() or options.json:
        raise click.UsageError("The REPL requires an interactive terminal. Use --help for one-shot commands.")
    skin = ReplSkin("tele2drive", version=VERSION, history_file=os.devnull)
    skin.display_name = "Tele2Drive Universal"
    skin.skill_install_cmd = "npx skills add SupratimSircar05/Tele2Drive-Universal --skill cli-anything-tele2drive"
    skin.print_banner()
    if skin.skill_path:
        skin.hint(skin.skill_path)
    session = skin.create_prompt_session()
    shared = ["--profile", str(options.profile)]
    if options.connection:
        shared += ["--connection", str(options.connection)]
    while True:
        try:
            line = skin.get_input(session, project_name=options.profile.name)
            if not line:
                continue
            if line in ("quit", "exit"):
                break
            if line == "help":
                skin.help({key: value.get_short_help_str() for key, value in cli.commands.items()})
                continue
            arguments = preserve_repl_paths(line)
            if arguments and arguments[0] != "repl":
                invoke([*shared, *arguments])
        except (EOFError, KeyboardInterrupt):
            break
        except ValueError as error:
            skin.error(str(error))
    skin.print_goodbye()


def invoke(args):
    json_mode = "--json" in args
    try:
        outcome = cli.main(args=args, standalone_mode=False)
        return outcome if isinstance(outcome, int) else 0
    except (click.ClickException, click.Abort, RuntimeError, ValueError, OSError, HTTPException, ParseError) as error:
        message = error.format_message() if isinstance(error, click.ClickException) else str(error) or "Aborted."
        if json_mode:
            click.echo(json.dumps({"ok": False, "error": message}, ensure_ascii=True))
        else:
            click.echo(f"Error: {message}", err=True)
        return getattr(error, "exit_code", 1)


def main():
    if os.name != "nt":
        def interrupt(_signum, _frame):
            raise KeyboardInterrupt()

        signal.signal(signal.SIGTERM, interrupt)
    try:
        raise SystemExit(invoke(sys.argv[1:]))
    except KeyboardInterrupt:
        raise SystemExit(130) from None
