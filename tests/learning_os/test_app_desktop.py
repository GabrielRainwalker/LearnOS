"""Desktop admission failures cannot create learner state or start any runtime."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, Mock,ANY

from learning_os.app import desktop
from learning_os.app.release import ReleaseError


class AppDesktopTests(unittest.TestCase):
    def setUp(self):
        # UI drawing is exercised separately; these admission tests retain the
        # same actual release-loader call and its fail-closed exceptions.
        self.patch=patch.object(desktop,'load_release_with_status',side_effect=lambda parent:desktop.load_release())
        self.patch.start();self.addCleanup(self.patch.stop)

    def test_missing_or_changed_release_stops_before_state_or_runtime(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-desktop-admission-test-') as temp:
            parent=Mock()
            with patch('tkinter.Tk',return_value=parent), patch('tkinter.messagebox.showerror') as dialog, \
                 patch.object(desktop,'PROJECT',Path(temp)), \
                 patch.object(desktop,'load_release',side_effect=ReleaseError('SYNTHETIC_PRIVATE_SENTINEL')), \
                 patch.object(desktop,'choose_profile') as choose, patch.object(desktop,'run') as run:
                self.assertEqual(desktop.main(),1)
                choose.assert_not_called();run.assert_not_called();dialog.assert_called_once()
                self.assertNotIn('SYNTHETIC_PRIVATE_SENTINEL',str(dialog.call_args))
            logs=list((Path(temp)/'.learning-os-release').glob('*.json'))
            self.assertEqual(len(logs),1)
            self.assertNotIn('SYNTHETIC_PRIVATE_SENTINEL',logs[0].read_text())
            self.assertFalse((Path(temp)/'.learning-os-app-state').exists())
            parent.destroy.assert_called_once()

    def test_cancelling_profile_choice_has_no_state_or_runtime_side_effect(self):
        with patch('tkinter.Tk',return_value=Mock()), patch.object(desktop,'load_release',return_value=Mock()), \
             patch.object(desktop,'choose_profile',return_value=None), patch.object(desktop,'run') as run, \
             patch.object(desktop,'create_profile') as create:
            self.assertEqual(desktop.main(),0)
            run.assert_not_called();create.assert_not_called()

    def test_resume_path_never_calls_profile_creation_or_source_review(self):
        folder=Path('C:/SYNTHETIC/app-profile');authority=Mock()
        with patch('tkinter.Tk',return_value=Mock()), patch.object(desktop,'load_release',return_value=authority), \
             patch.object(desktop,'choose_profile',return_value=('resume',folder,False)), \
             patch.object(desktop,'open_profile',return_value=folder), patch.object(desktop,'run') as run, \
             patch.object(desktop,'create_profile') as create, patch.object(desktop,'review_arithmetic') as review:
            self.assertEqual(desktop.main(),0)
            run.assert_called_once_with(authority,folder,parent=ANY)
            create.assert_not_called();review.assert_not_called()

    def test_runtime_verification_failure_precedes_profile_or_mock_access(self):
        authority=Mock();authority.verify.side_effect=ReleaseError('changed')
        with patch.object(desktop,'open_profile',side_effect=AssertionError('must not open')):
            with self.assertRaises(ReleaseError):desktop.run(authority,Path('unrelated'))

    def test_library_administration_returns_to_profile_choice_without_starting_study(self):
        folder=Path('C:/SYNTHETIC/app-profile')
        with patch('tkinter.Tk',return_value=Mock()),patch.object(desktop,'load_release',return_value=Mock()), \
             patch.object(desktop,'choose_profile',side_effect=[('library',folder,False),None]), \
             patch('learning_os.app.library_desktop.add_material') as add,patch.object(desktop,'run') as run:
            self.assertEqual(desktop.main(),0);add.assert_called_once();run.assert_not_called()

    def test_cancelled_readonly_verification_cannot_select_or_create_state(self):
        from learning_os.app.tasks import StartupCancelled
        with patch('tkinter.Tk',return_value=Mock()),patch.object(desktop,'load_release',side_effect=StartupCancelled()), \
             patch.object(desktop,'choose_profile') as choose,patch.object(desktop,'create_profile') as create:
            self.assertEqual(desktop.main(),0);choose.assert_not_called();create.assert_not_called()

    def test_grounding_administration_returns_to_profile_choice_without_starting_study(self):
        folder=Path('C:/SYNTHETIC/app-profile')
        with patch('tkinter.Tk',return_value=Mock()),patch.object(desktop,'load_release',return_value=Mock()), \
             patch.object(desktop,'choose_profile',side_effect=[('grounding',folder,False),None]), \
             patch('learning_os.app.library_desktop.review_relations') as review,patch.object(desktop,'run') as run:
            self.assertEqual(desktop.main(),0);review.assert_called_once();run.assert_not_called()

    def test_derived_practice_administration_returns_without_starting_study(self):
        folder=Path('C:/SYNTHETIC/app-profile')
        with patch('tkinter.Tk',return_value=Mock()),patch.object(desktop,'load_release',return_value=Mock()), \
             patch.object(desktop,'choose_profile',side_effect=[('practice',folder,False),None]), \
             patch('learning_os.app.library_desktop.create_practice') as create,patch.object(desktop,'run') as run:
            self.assertEqual(desktop.main(),0);create.assert_called_once();run.assert_not_called()

