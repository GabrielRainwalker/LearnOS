"""Strict local contracts. No runtime types, provider configuration, or secrets."""
import json
from dataclasses import dataclass


class ContractError(ValueError):
    pass


PHASES = ("Target", "Input", "ClosedAttempt", "Diagnose", "Intervene", "Vary", "ModelSelect", "Gate", "Schedule", "Advance", "Prerequisite")
ACTIONS = ("orient", "read", "attempt", "hint", "retry", "vary", "select_model", "stop", "advance")
HINTS = ("none", "H0", "H1", "H2", "H3", "H4", "reveal")
DIAGNOSES = ("sem_modelo", "sem_acesso", "sem_execucao", "sem_selecao")
QUANTITIES = ("dhkl_nm", "theta_deg", "two_theta_deg")


def _text(value, name, *, optional=False):
    if not isinstance(value, str) or (not optional and not value.strip()) or len(value) > 8000:
        raise ContractError(f"invalid {name}")
    return value


def _enum(value, choices, name):
    if not isinstance(value, str) or value not in choices:
        raise ContractError(f"invalid {name}")
    return value


def strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ContractError("duplicate JSON key")
            result[key] = value
        return result

    def constant(_):
        raise ContractError("non-finite JSON number")

    try:
        if not isinstance(raw, str) or len(raw) > 16000:
            raise ContractError("invalid submission envelope")
        return json.loads(raw, object_pairs_hook=pairs, parse_constant=constant)
    except (ValueError, TypeError) as exc:
        raise ContractError("invalid JSON submission") from exc


@dataclass(frozen=True)
class Target:
    target_id: str
    item_id: str
    instruction: str
    retention: str
    required_slots: tuple[str, ...]

    def __post_init__(self):
        for name in ("target_id", "item_id", "instruction"):
            _text(getattr(self, name), name)
        _enum(self.retention, ("descartar", "consultar", "fluente"), "retention")
        supported = ("closed_production", "novel_execution", "later_retrieval", "unlabelled_selection")
        if not isinstance(self.required_slots, tuple) or not self.required_slots or len(set(self.required_slots)) != len(self.required_slots):
            raise ContractError("invalid slots")
        for slot in self.required_slots:
            _enum(slot, supported, "slot")


def ponder_target():
    return Target("ponder_bragg_2theta", "ponder-item-1",
                  "Calcule dhkl cúbico e theta / 2theta pela Lei de Bragg, com fórmulas e conta.",
                  "fluente", ("closed_production", "novel_execution", "later_retrieval"))


@dataclass(frozen=True)
class LearnerSubmission:
    production: str
    values: dict

    @classmethod
    def parse(cls, raw, *, quantities=QUANTITIES):
        data = strict_json(raw)
        if not isinstance(data, dict) or set(data) != {"production", "values"}:
            raise ContractError("submission accepts only production and values")
        _text(data["production"], "production")
        if not isinstance(data["values"], dict) or not set(data["values"]).issubset(quantities):
            raise ContractError("invalid quantities")
        # The domain owns numeric parsing. Copy so callers cannot mutate captured input.
        return cls(data["production"], dict(data["values"]))


@dataclass(frozen=True)
class TutorTurn:
    phase: str
    action_kind: str
    instruction: str
    source_visibility: str
    hint_level: str
    diagnosis: str | None
    internal_notes: str = ""

    @classmethod
    def parse(cls, data):
        required = {"phase", "action_kind", "instruction", "source_visibility", "hint_level", "diagnosis"}
        if not isinstance(data, dict) or not required.issubset(data) or not set(data).issubset(required | {"internal_notes"}):
            raise ContractError("invalid TutorTurn fields")
        _enum(data["phase"], PHASES, "phase")
        _enum(data["action_kind"], ACTIONS, "action_kind")
        _enum(data["source_visibility"], ("visible", "hidden"), "source_visibility")
        _enum(data["hint_level"], HINTS, "hint_level")
        _text(data["instruction"], "instruction")
        if data["diagnosis"] is not None:
            _enum(data["diagnosis"], DIAGNOSES, "diagnosis")
        _text(data.get("internal_notes", ""), "internal_notes", optional=True)
        return cls(**data)

    @classmethod
    def schema(cls):
        return {"type": "object", "additionalProperties": False,
                "required": ["phase", "action_kind", "instruction", "source_visibility", "hint_level", "diagnosis"],
                "properties": {
                    "phase": {"type": "string", "enum": list(PHASES)},
                    "action_kind": {"type": "string", "enum": list(ACTIONS)},
                    "instruction": {"type": "string", "minLength": 1, "maxLength": 8000},
                    "source_visibility": {"type": "string", "enum": ["visible", "hidden"]},
                    "hint_level": {"type": "string", "enum": list(HINTS)},
                    "diagnosis": {"enum": [None, *DIAGNOSES]},
                    "internal_notes": {"type": "string", "maxLength": 8000}}}


@dataclass(frozen=True)
class TurnDecision:
    status: str
    instruction: str | None = None
    source_visibility: str = "hidden"
    error: str | None = None
