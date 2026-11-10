"""Fixed K3 Low latency budgets; independent of token and spending limits."""
from dataclasses import dataclass, asdict
import math
from learning_os.surface.usage import ForwardingError


@dataclass(frozen=True)
class TimeoutPolicy:
    connect: float = 10
    write: float = 10
    headers: float = 120
    body: float = 15
    pool: float = 1
    forwarder: float = 180
    gate: float = 195
    agent: float = 200
    worker: float = 210


K3_LOW_TIMEOUTS = TimeoutPolicy()


def offline_caps(values):
    """Private local-mock fault injection may only shorten fixed budgets."""
    if not isinstance(values, dict) or set(values) - set(asdict(K3_LOW_TIMEOUTS)):
        raise ForwardingError('request_not_admitted')
    result = asdict(K3_LOW_TIMEOUTS)
    for name, number in values.items():
        if type(number) not in (int, float) or not math.isfinite(number) or not 0 < number <= result[name]:
            raise ForwardingError('request_not_admitted')
        result[name] = number
    return TimeoutPolicy(**result)
