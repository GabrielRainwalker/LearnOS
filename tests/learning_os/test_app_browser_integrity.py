"""The Edge loader alone cannot certify the installed browser implementation."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.app.browser_integrity import browser_runtime_roots, runtime_digest


class BrowserIntegrityTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-edge-integrity-')
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)/'Edge'/'Application';self.root.mkdir(parents=True)
        self.exe=self.root/'msedge.exe';self.exe.write_bytes(b'LOADER')
        self.version=self.root/'156.0.1.2';self.version.mkdir()
        self.engine=self.version/'msedge.dll';self.engine.write_bytes(b'ENGINE1')
        (self.version/'resources.pak').write_bytes(b'RESOURCES')

    def test_changed_engine_with_same_loader_size_and_timestamp_invalidates(self):
        before=runtime_digest(self.exe);stamp=self.engine.stat()
        self.engine.write_bytes(b'ENGINE2');os.utime(self.engine,ns=(stamp.st_atime_ns,stamp.st_mtime_ns))
        self.assertEqual(self.exe.read_bytes(),b'LOADER')
        self.assertNotEqual(runtime_digest(self.exe),before)

    def test_resources_helpers_and_new_version_change_the_binding(self):
        before=runtime_digest(self.exe)
        helper=self.root/'PlatformExperiencesHelper';helper.mkdir()
        (helper/'helper.exe').write_bytes(b'HELPER');after=runtime_digest(self.exe)
        self.assertNotEqual(after,before)
        (self.version/'resources.pak').write_bytes(b'OTHER');self.assertNotEqual(runtime_digest(self.exe),after)
        after=runtime_digest(self.exe);new=self.root/'156.0.1.3';new.mkdir()
        (new/'msedge.dll').write_bytes(b'NEW ENGINE');self.assertNotEqual(runtime_digest(self.exe),after)

    def test_metadata_and_byte_hash_select_the_same_installation_roots(self):
        root,selected=browser_runtime_roots(self.exe)
        self.assertEqual(root,self.root)
        self.assertIn('msedge.exe',selected);self.assertIn('156.0.1.2',selected)
        for name in selected:self.assertTrue((root/name).is_relative_to(root))

    def test_between_stage_metadata_guard_includes_engine_and_resources(self):
        from types import SimpleNamespace
        from learning_os.surface.offline_stages import snapshot_metadata
        home=Path(self.temp.name)
        args=SimpleNamespace(hermes_source=home/'hermes',hermes_site_packages=home/'site',
            hermes_python=home/'hp'/'python.exe',core_python=home/'cp'/'python.exe',
            browser_node_modules=home/'node_modules',browser_executable=self.exe,
            browser_node=home/'node.exe',app_release=True,ingestion=False)
        before=snapshot_metadata(args)
        self.assertIn(str(self.engine),before);self.assertIn(str(self.version/'resources.pak'),before)
        self.engine.write_bytes(b'CHANGED ENGINE')
        self.assertNotEqual(snapshot_metadata(args),before)

    def test_missing_version_or_engine_is_not_a_loader_only_fallback(self):
        self.engine.unlink()
        with self.assertRaises(ValueError):runtime_digest(self.exe)
        (self.version/'resources.pak').unlink();self.version.rmdir()
        with self.assertRaises(ValueError):runtime_digest(self.exe)

    def test_profile_or_unknown_browser_path_refused_before_file_access(self):
        for value in ('relative/msedge.exe',str(Path(self.temp.name)/'profiles'/'learning-os'/'msedge.exe'),
                      str(self.root/'chrome.exe')):
            with patch.object(Path,'is_file',side_effect=AssertionError('unexpected path access')):
                with self.assertRaises(ValueError):browser_runtime_roots(value)

    def test_installation_links_are_refused(self):
        original=Path.is_junction
        with patch.object(Path,'is_junction',lambda p:p==self.version or original(p)):
            with self.assertRaises(ValueError):browser_runtime_roots(self.exe)

