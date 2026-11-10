"""Synthetic reviewed-price date for mocks only; never imported by production."""
NOW = 1792010000.0  # Same 2026-10-14 fixture as the existing second/third suites.


def price_clock():
    return NOW


def bind_synthetic_price_clock():
    """Only synthetic-install test interpreters call this alongside DNS/CA DI.

    Execute the unchanged production predicate with its explicit clock argument.
    Never replace its result, rates, validity window or authorization checks.
    """
    from learning_os.surface import smoke_authorization
    original = smoke_authorization.billing_preflight
    def preflight(size, *, acknowledged=False, clock=price_clock):
        return original(size, acknowledged=acknowledged, clock=clock)
    smoke_authorization.billing_preflight = preflight
