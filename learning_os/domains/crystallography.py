"""Local Ponder oracle. Never serialize reference values into model context."""
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from learning_os.harness.contracts import ContractError, QUANTITIES

_REFERENCE = {"dhkl_nm": Decimal("0.2087"), "theta_deg": Decimal("21.68"), "two_theta_deg": Decimal("43.36")}
_TOLERANCE = {"dhkl_nm": Decimal("0.02"), "theta_deg": Decimal("0.05"), "two_theta_deg": Decimal("0.05")}


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ContractError("invalid numeric quantity")
    try:
        result = Decimal(str(value))
    except InvalidOperation as exc:
        raise ContractError("invalid numeric quantity") from exc
    if not result.is_finite() or len(str(value)) > 80 or abs(result) > Decimal("1e12"):
        raise ContractError("invalid numeric quantity")
    return result


@dataclass(frozen=True)
class Verification:
    checks: dict[str, bool]
    missing: tuple[str, ...]
    status: str


def verify(values):
    if not isinstance(values, dict) or not set(values).issubset(QUANTITIES):
        raise ContractError("invalid quantities")
    checks = {name: abs(number(value) - _REFERENCE[name]) <= _TOLERANCE[name] for name, value in values.items()}
    missing = tuple(name for name in QUANTITIES if name not in values)
    status = "incomplete" if missing else "correct" if all(checks.values()) else "incorrect"
    return Verification(checks, missing, status)
