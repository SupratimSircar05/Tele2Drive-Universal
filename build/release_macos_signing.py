"""Sign and notarize the production macOS desktop and standalone CLI."""

import argparse
import base64
from contextlib import contextmanager
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import shlex
import shutil
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]


def run(*args, **kwargs):
    return subprocess.run(args, text=True, check=True, **kwargs)


def keychain_command(action, *args):
    # Passwords are passed only to the native security utility. A failure must
    # not emit its command line or either password in the build logs.
    result = subprocess.run(["/usr/bin/security", action, *args], capture_output=True)
    if result.returncode:
        raise RuntimeError(f"macOS keychain operation {action} failed (exit {result.returncode}).")


def required(env, *names):
    for name in names:
        if not env.get(name, "").strip():
            raise RuntimeError(f"Production signing configuration is missing: {name}")


@contextmanager
def signing_environment():
    values = os.environ.copy()
    required(values, "APPLE_CERTIFICATE_P12_BASE64", "APPLE_CERTIFICATE_PASSWORD",
             "APPLE_NOTARY_KEY_P8_BASE64", "APPLE_NOTARY_KEY_ID", "APPLE_NOTARY_ISSUER_ID",
             "APPLE_SIGNING_TEAM_ID")
    team = values["APPLE_SIGNING_TEAM_ID"]
    if not re.fullmatch(r"[A-Z0-9]{10}", team, flags=re.ASCII):
        raise RuntimeError("APPLE_SIGNING_TEAM_ID must be the expected Apple Developer Team ID.")
    keychains = shlex.split(run("/usr/bin/security", "list-keychains", "-d", "user", capture_output=True).stdout)
    with tempfile.TemporaryDirectory(prefix="tele2drive-signing-") as temp:
        root = Path(temp)
        p12 = root / "signing.p12"
        p8 = root / "notarization.p8"
        for file, name in [(p12, "APPLE_CERTIFICATE_P12_BASE64"), (p8, "APPLE_NOTARY_KEY_P8_BASE64")]:
            try:
                file.write_bytes(base64.b64decode(values.pop(name), validate=True))
            except ValueError:
                raise RuntimeError(f"{name} must contain base64-encoded Apple key material.") from None
            file.chmod(0o600)
        password = values.pop("APPLE_CERTIFICATE_PASSWORD")
        keychain = str(root / "release.keychain-db")
        keychain_password = secrets.token_hex(24)
        keychain_command("create-keychain", "-p", keychain_password, keychain)
        try:
            keychain_command("set-keychain-settings", "-lut", "14400", keychain)
            keychain_command("unlock-keychain", "-p", keychain_password, keychain)
            keychain_command("import", str(p12), "-P", password, "-k", keychain, "-f", "pkcs12",
                             "-T", "/usr/bin/codesign", "-T", "/usr/bin/security")
            keychain_command("set-key-partition-list", "-S", "apple-tool:,apple:,codesign:",
                             "-s", "-k", keychain_password, keychain)
            keychain_command("list-keychains", "-d", "user", "-s", keychain, *keychains)
            identities = run("/usr/bin/security", "find-identity", "-v", "-p", "codesigning",
                             keychain, capture_output=True).stdout
            matches = re.findall(rf'([0-9A-Fa-f]{{40}}) "Developer ID Application: [^"\n]+ \({team}\)"',
                                 identities, flags=re.ASCII)
            if len(matches) != 1:
                raise RuntimeError("The Apple signing keychain must contain one valid Developer ID Application identity for the expected team.")
            p12.unlink()
            values.update({
                "CSC_KEYCHAIN": keychain,
                "RELEASE_MAC_IDENTITY": matches[0],
                "APPLE_API_KEY": str(p8),
                "APPLE_API_KEY_ID": values.pop("APPLE_NOTARY_KEY_ID"),
                "APPLE_API_ISSUER": values.pop("APPLE_NOTARY_ISSUER_ID"),
            })
            yield values
        finally:
            try:
                keychain_command("list-keychains", "-d", "user", "-s", *keychains)
            finally:
                keychain_command("delete-keychain", keychain)


def verify_macos_signature(artifact, team, deep=False):
    options = ["--deep"] if deep else []
    run("/usr/bin/codesign", "--verify", "--strict", *options, str(artifact))
    info = run("/usr/bin/codesign", "--display", "--verbose=4", str(artifact), capture_output=True).stderr
    if f"TeamIdentifier={team}" not in info.splitlines() or "Authority=Developer ID Application:" not in info:
        raise RuntimeError(f"Unexpected macOS signing identity for {artifact.name}.")


def notarize(artifact, env):
    result = run("/usr/bin/xcrun", "notarytool", "submit", str(artifact),
                 "--key", env["APPLE_API_KEY"], "--key-id", env["APPLE_API_KEY_ID"],
                 "--issuer", env["APPLE_API_ISSUER"], "--wait", "--timeout", "25m",
                 "--output-format", "json", capture_output=True)
    note = json.loads(result.stdout)
    if note.get("status") != "Accepted":
        raise RuntimeError(f"Apple notarization did not accept {artifact.name} (submission {note.get('id')}).")
    print(f"Apple notarization accepted {artifact.name} (submission {note['id']}).", flush=True)


def sign_cli(bundle, executable, workspace):
    env = os.environ
    required(env, "RELEASE_MAC_IDENTITY", "APPLE_SIGNING_TEAM_ID",
             "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER")
    identity = env["RELEASE_MAC_IDENTITY"]
    team = env["APPLE_SIGNING_TEAM_ID"]
    node = bundle / "backend" / "node"
    entitlements = workspace / "node-entitlements.plist"
    entitlements.write_bytes(plistlib.dumps({
        "com.apple.security.cs.allow-jit": True,
        "com.apple.security.cs.allow-unsigned-executable-memory": True,
    }))
    for native in [node, *sorted(bundle.glob("backend/node_modules/**/*.node"))]:
        options = ["--entitlements", str(entitlements)] if native == node else []
        run("/usr/bin/codesign", "--force", "--sign", identity, "--timestamp", "--options", "runtime",
            *options, str(native))
        verify_macos_signature(native, team)
    verify_macos_signature(executable, team)
    # NotaryTool accepts a ZIP of standalone binaries. Tickets apply to the
    # same signed binaries later packed byte-for-byte into the release tarball.
    submission = workspace / "standalone-cli-notarization.zip"
    run("/usr/bin/ditto", "-c", "-k", "--keepParent", str(bundle), str(submission))
    notarize(submission, env)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arch", choices=["x64", "arm64"], required=True)
    parser.add_argument("--node-version", required=True)
    options = parser.parse_args()
    npm = shutil.which("npm")
    if not npm or sys.platform != "darwin":
        raise RuntimeError("Production macOS signing must run with npm on a native macOS host.")
    with signing_environment() as env:
        run(npm, "run", "dist", "--", f"--{options.arch}",
            "--config=build/production-signing.config.cjs", cwd=ROOT, env=env)
        dmg = next((ROOT / "dist").glob(f"Tele2Drive-Universal-GUI-*-macos-{options.arch}.dmg"))
        app = next((ROOT / "dist").glob("mac*/Tele2Drive Universal.app"))
        for artifact in (app, dmg):
            verify_macos_signature(artifact, env["APPLE_SIGNING_TEAM_ID"], deep=artifact == app)
        run("/usr/bin/xcrun", "stapler", "validate", str(app))
        run("/usr/sbin/spctl", "--assess", "--type", "execute", "--verbose=2", str(app))
        notarize(dmg, env)
        run("/usr/bin/xcrun", "stapler", "staple", str(dmg))
        run("/usr/bin/xcrun", "stapler", "validate", str(dmg))
        run("/usr/sbin/spctl", "--assess", "--type", "open", "--context", "context:primary-signature",
            "--verbose=2", str(dmg))
        run("/usr/bin/hdiutil", "verify", str(dmg))
        run(sys.executable, str(ROOT / "build" / "package-cli.py"), "--node-version", options.node_version,
            "--production-signing", cwd=ROOT, env=env)


if __name__ == "__main__":
    main()
