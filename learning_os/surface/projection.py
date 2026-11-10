"""Positive, provenance-based context construction; never redact a raw transcript."""
import hashlib
import json
from pathlib import Path

from learning_os.harness.contracts import TutorTurn
from learning_os.harness.policy import canonical_instruction
from learning_os.hermes.harness_plugin.adapter import TOOL_NAME

PROJECT = Path(__file__).resolve().parents[2]
PIN = "eb8d21f482142c236550762ebdb5df4004c39696"
SKILL_AUDIT = {
    "learning-protocol": {
        "sha256": "9a0dd3a39530e8c1f9dae64276418d05af4b85b99fdf408b356f3fb439521bde",
        "included": "one tutor; one action; phase restriction; hidden sources; no mastery writes",
        "excluded": "hint ladder teaching descriptions, document paths, obsolete installation claims",
    },
    "crystallography": {
        "sha256": "9092cf5d89422ee8eab975d5e05f466802d51df40ac2e26665fa254d2c69767e",
        "included": "production format; public quantity field names; no numeric answer delivery",
        "excluded": "spacing and Bragg formulas, angle explanation, diagnosis teaching, fixture paths",
    },
}
# Authored operational projection of the two audited skills. No verbatim skill loading.
OPERATIONS = (
    "Learning_OS: one tutor, one action in the current phase. Sources remain hidden. "
    "Only the deterministic harness changes state or mastery. Propose through "
    "learning_os_tutor_turn. Never deliver requested answers, formulas, or worked steps. "
    "Domain package: crystallography. Learner production uses formulas and calculation; "
    "public fields are dhkl_nm, theta_deg, two_theta_deg."
)


def verify_skills(project=PROJECT):
    for name, audit in SKILL_AUDIT.items():
        path = Path(project) / ".hermes/skills" / name / "SKILL.md"
        if hashlib.sha256(path.read_bytes()).hexdigest() != audit["sha256"]:
            raise RuntimeError("skill_audit_changed")


def build_request(harness, session_id, *, learner_production="", error=None):
    with harness._store.lock:
        return _build_request(harness,session_id,learner_production=learner_production,error=error)


def _build_request(harness, session_id, *, learner_production="", error=None):
    verify_skills()
    pack=harness.domain_pack(session_id)
    from learning_os.harness.domain_binding import request_binding
    frame=request_binding(harness,session_id)
    if frame:
        # Parent verifies the original sources. Workers validate pinned evidence
        # in SQLite and have no source-file read permission.
        harness.verify_sources(session_id)
    state = harness.state(session_id)
    attempt = harness.attempt(state["current_attempt"]) if state["current_attempt"] else None
    verification = attempt["verification"] if attempt else {}
    if frame and learner_production:
        row=harness._store.db.execute('SELECT raw_json FROM submissions WHERE session_id=? AND attempt_id=? ORDER BY rowid DESC LIMIT 1',
                                      (session_id,state['current_attempt'])).fetchone()
        if not row or json.loads(row[0])['production']!=learner_production:
            raise ValueError('production_not_bound')
    public = {
        "target": state["target"]["instruction"], "phase": state["phase"],
        "source_visibility": "hidden", "hint_level": state["hint_level"],
        "verdict": attempt["status"] if attempt else None,
        "failed": sorted(k for k, v in verification.get("checks", {}).items() if v is False),
        "missing": verification.get("missing", []),
        "diagnosis": attempt["diagnosis"] if attempt else None,
    }
    authorized=harness.complete_choices(session_id)
    arithmetic=pack.domain_id=='integer_addition_v1'
    extended=hasattr(pack,'public_parameters')
    if arithmetic:
        public['domain']='integer_addition_v1'
    public.update(frame)
    if authorized is not None:
        public['authorized_instruction_ids']=authorized
    # Hint content only after a failed attempt, never in independent recall.
    if state["phase"] == "Diagnose" and attempt and attempt["status"] == "incorrect":
        public["permitted_instructions"] = {h:pack.canonical('hint',h) for h in pack.supported_hint_levels}
    elif state["phase"] == "Intervene":
        public["permitted_instruction"] = canonical_instruction("retry")
    if error is not None:
        # Host-generated code only. Never put a rejected proposal/error exception in context.
        if error not in {"invalid_turn", "noncanonical_instruction", "forbidden_output", "wrong_phase",
                         "forbidden_transition", "assistance_mismatch", "assistance_downgrade",
                         "hint_requires_level", "early_reveal", "intervention_requires_failed_attempt_and_diagnosis"}:
            error = "invalid_turn"
        public["validation_error"] = error
    return {"model": "offline-stub", "max_tokens": 512, "temperature": 0,
            "messages": [{"role": "system", "content": ("Learning_OS: one tutor; hidden sources; only the deterministic harness changes state or mastery. "
                "Use learning_os_tutor_turn to select one authorized canonical action. Never supply answers, formulas, code or worked steps."
                if extended else ("Learning_OS: one tutor; one authorized action; hidden sources; "
                "only the deterministic harness changes state or mastery. Use learning_os_tutor_turn. "
                "Never supply answers, formulas, or worked steps. Domain: integer addition. Public field: total_matches."
                if arithmetic else OPERATIONS))},
                         {"role": "user", "content": json.dumps(public, ensure_ascii=False, sort_keys=True)},
                         {"role": "user", "content": learner_production or "continue"}],
            "tools": [{"type": "function", "function": {"name": TOOL_NAME,
                       "description": "Propose one canonical action; cannot create mastery evidence.",
                       "parameters": TutorTurn.schema()}}]}


def assert_current_request(harness,session_id,request):
    """Compatibility entry point for the adapter; authority lives in the harness."""
    from learning_os.harness.domain_binding import assert_current_request as check
    check(harness,session_id,request)
