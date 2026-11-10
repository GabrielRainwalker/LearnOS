"""Closed code-owned registry. No discovery, document imports or registration API."""
from types import MappingProxyType

from learning_os.domains.packs import builtins
from learning_os.harness.contracts import ContractError

_PACKS = MappingProxyType({(pack.domain_id, pack.version): pack for pack in builtins()})


def get_pack(domain_id, version):
    if type(domain_id) is not str or type(version) is not int:
        raise ContractError('domain_package_not_supported')
    try: return _PACKS[(domain_id, version)]
    except KeyError: raise ContractError('domain_package_not_supported') from None


def registered_packs():
    return tuple(_PACKS.values())
