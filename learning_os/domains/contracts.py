"""Domain capabilities, never a second controller or a mastery writer."""
from dataclasses import dataclass
from typing import Protocol

from learning_os.harness.contracts import Target


@dataclass(frozen=True)
class InputField:
    name: str
    representation: str
    unit: str


class DomainPackage(Protocol):
    domain_id: str
    version: int
    input_fields: tuple[InputField, ...]
    supported_hint_levels: tuple[str, ...]

    def target(self) -> Target: ...
    def descriptor(self) -> dict: ...
    def submission_schema(self) -> dict: ...
    def parse_submission(self, raw: str): ...
    def verify(self, values: dict, production: str | None = None): ...
    def canonical(self, action: str, hint: str = 'none') -> str: ...
    @property
    def contract_hash(self) -> str: ...
