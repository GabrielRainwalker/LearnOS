import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.surface.certification import digest_tree, assert_unchanged
from learning_os.surface.server import LocalSurface


class ActivationTests(unittest.TestCase):
    def test_default_activation_denied(self):
        with self.assertRaisesRegex(RuntimeError, "activation_disabled"):
            LocalSurface(None)

    def test_json_report_cannot_authorize_surface(self):
        with self.assertRaisesRegex(RuntimeError, "activation_disabled"):
            LocalSurface(None, {"offline_activation_permitted": True, "offline_tests_passed": True})

    def test_changed_code_invalidates_fingerprint(self):
        with tempfile.TemporaryDirectory() as temp:
            source = Path(temp) / "example.py"
            source.write_text("first", encoding="utf-8")
            first = digest_tree(temp, {".py"})
            source.write_text("second", encoding="utf-8")
            self.assertNotEqual(first, digest_tree(temp, {".py"}))

    def test_stale_commit_configuration_or_manifest_denies(self):
        with patch("learning_os.surface.certification.fingerprints", return_value={"commit": "new"}):
            with self.assertRaisesRegex(RuntimeError, "changed"):
                assert_unchanged(None, {"commit": "old"})
