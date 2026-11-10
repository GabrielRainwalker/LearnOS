"""Synthetic in-memory capabilities exercise profile/runtime admission, not paid transport."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.app.permit import OfflineAppPermit
from learning_os.app.profiles import propose_profile, create_profile
from learning_os.app.release import ReleaseAuthority, ReleaseError
from learning_os.surface.live_transport import OwnedMockForwardingRuntime


class AppPermitTests(unittest.TestCase):
    def test_json_and_missing_authorities_never_activate_profiles(self):
        for value in (None,{}, {'offline_application_passed':True}):
            with patch('learning_os.app.permit.open_profile',side_effect=AssertionError('must not open')):
                with self.assertRaises(ReleaseError): OfflineAppPermit(value,Path('unrelated-state'),None)

    def test_no_incomplete_authority_or_arbitrary_runtime_is_accepted(self):
        authority=object.__new__(ReleaseAuthority)
        with self.assertRaises(ReleaseError): OfflineAppPermit(authority,Path('state'),None)
        with patch.object(ReleaseAuthority,'verify'):
            with self.assertRaises(ReleaseError): OfflineAppPermit(authority,Path('state'),object())

    def test_profile_bound_permit_cannot_be_reused_with_another_runtime(self):
        from learning_os.surface.catalog_session import CatalogSession
        with tempfile.TemporaryDirectory(prefix='learning-os-app-permit-test-') as temp:
            proposal=propose_profile(Path(temp).resolve()/'.learning-os-app-state','Synthetic')
            root=create_profile(proposal,proposal.confirmation)
            authority=object.__new__(ReleaseAuthority);authority.fingerprints={}
            # This is an explicit synthetic capability test, not report import
            # or an activation procedure. Real authority issuance is certified.
            runtime=object.__new__(OwnedMockForwardingRuntime)
            with patch.object(ReleaseAuthority,'verify') as verify:
                permit=OfflineAppPermit(authority,root,runtime)
            verify.assert_called_once()
            self.assertTrue(permit.workspace)
            with self.assertRaisesRegex(ValueError,'runtime_binding'):
                CatalogSession(root/'learning-os.sqlite3',root/'surface.sqlite3',None,permit)

