"""An offline sealed release may open only an explicitly created app profile."""
from learning_os.app.profiles import open_profile
from learning_os.app.release import ReleaseAuthority, ReleaseError
from learning_os.surface.catalog_session import CatalogDevelopmentPermit
from learning_os.surface.live_transport import OwnedMockForwardingRuntime


class OfflineAppPermit(CatalogDevelopmentPermit):
    def __init__(self, authority, root, runtime):
        if type(authority) is not ReleaseAuthority:
            raise ReleaseError('sealed_release_required')
        authority.verify()
        if type(runtime) is not OwnedMockForwardingRuntime:
            raise ReleaseError('offline_owned_runtime_required')
        self.root=open_profile(root)
        self.fingerprints=authority.fingerprints
        self.workspace=True
        self.runtime=runtime

