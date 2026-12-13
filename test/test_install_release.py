"""Regression tests for installer release selection and signature checks."""

import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request


INSTALLER = runpy.run_path(str(Path(__file__).resolve().parents[1] / "install.py"))
GLOBALS = INSTALLER["select_release"].__globals__
RELEASES = INSTALLER["RELEASES"]


class InstallerReleaseTest(unittest.TestCase):
    def select(self, tags, manifests, *, installed="", version=None):
        attempts = []

        def request(url, target):
            if url.endswith(".atom"):
                links = "".join(f'<entry><link href="{RELEASES}/tag/{tag}"/></entry>' for tag in tags)
                target.write_text(f"<feed>{links}</feed>", encoding="utf-8")
                return
            tag = url.split("/")[-2]
            attempts.append(tag)
            if tag not in manifests:
                raise HTTPError(url, 404, "Not Found", None, None)
            target.write_text("", encoding="utf-8")

        with tempfile.TemporaryDirectory() as scratch, patch.dict(GLOBALS, github_request=request):
            tag, _ = INSTALLER["select_release"](version, Path(scratch), installed)
        return tag, attempts

    def test_default_numeric_order_and_missing_release(self):
        tags = ["v1.0.9", "v2.0.0-beta.10", "v1.0.10", "v1.1.0"]
        self.assertEqual(self.select(tags, {"v1.0.9", "v1.0.10"}), ("v1.0.10", ["v1.1.0", "v1.0.10"]))

    def test_existing_stable_install_stays_on_stable_channel(self):
        tags = ["v2.0.0-beta.10", "v1.0.9"]
        self.assertEqual(self.select(tags, {*tags, "v1.0.10"}, installed="v1.0.10"), ("v1.0.10", ["v1.0.10"]))

    def test_newer_beta_is_not_replaced_by_an_older_stable_release(self):
        tags = ["v1.1.0-beta.9", "v1.0.0", "v1.1.0-beta.10"]
        self.assertEqual(self.select(tags, set(tags), installed=tags[0]), (tags[2], [tags[2]]))

    def test_beta_upgrades_to_newer_stable_release(self):
        tags = ["v1.2.0-beta.1", "v1.1.0"]
        self.assertEqual(self.select(tags, set(tags), installed="v1.1.0-beta.7"), (tags[1], [tags[1]]))

    def test_explicit_version_can_select_an_older_build(self):
        self.assertEqual(self.select([], {"v1.0.0"}, installed="v1.0.10", version="v1.0.0"),
                         ("v1.0.0", ["v1.0.0"]))

    def test_download_rejects_https_to_http_redirect(self):
        handler = INSTALLER["HTTPSRedirectHandler"]()
        with self.assertRaisesRegex(ValueError, "HTTPS"):
            handler.redirect_request(Request("https://example.com/download"), None, 302,
                                     "Found", {}, "http://example.com/package")

    def test_stable_requires_verified_signer_metadata(self):
        content = json.dumps({"schema": 1, "macos": {"team_id": "ABCDEFGHIJ"},
                              "windows": {"publisher": "Tele2Drive Publisher"}}).encode()
        checksum = hashlib.sha256(content).hexdigest()

        def request(_, target):
            target.write_bytes(content)

        with tempfile.TemporaryDirectory() as scratch, patch.dict(GLOBALS, github_request=request):
            self.assertIsNone(INSTALLER["release_signers"]("v1.0.0-beta.7", {}, Path(scratch)))
            with self.assertRaisesRegex(ValueError, "missing its signing information"):
                INSTALLER["release_signers"]("v1.0.0", {}, Path(scratch))
            with self.assertRaisesRegex(ValueError, "Checksum verification failed"):
                INSTALLER["release_signers"]("v1.0.0", {"SIGNING.json": "0" * 64}, Path(scratch))
            names = INSTALLER["release_signers"]("v1.0.0", {"SIGNING.json": checksum}, Path(scratch))
            self.assertEqual(names, ("ABCDEFGHIJ", "Tele2Drive Publisher"))

    def test_native_code_checks_require_the_release_identity(self):
        with patch.object(INSTALLER["subprocess"], "run") as run:
            signers = ("ABCDEFGHIJ", "Tele2Drive Publisher")
            INSTALLER["verify_stable_program"](Path("staged"), "gui", "Darwin", signers)
            self.assertIn('certificate leaf[subject.OU] = "ABCDEFGHIJ"', run.call_args_list[0].args[0][5])
            self.assertIn("execute", run.call_args_list[1].args[0])
            INSTALLER["verify_stable_program"](Path("staged"), "cli", "Windows", signers)
            self.assertIn("TimeStamperCertificate", run.call_args.args[0][-1])
            self.assertEqual(run.call_args.kwargs["env"]["T2D_EXPECTED_PUBLISHER"], signers[1])


if __name__ == "__main__":
    unittest.main()
