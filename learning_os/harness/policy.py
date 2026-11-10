"""Small deterministic state machine. Public operations are trusted host APIs, not tools."""
import json
from dataclasses import asdict, replace

from learning_os.domains.crystallography import verify
from learning_os.harness.contracts import (ContractError, HINTS, LearnerSubmission, Target, TutorTurn, TurnDecision)
from learning_os.harness.store import Store
from learning_os.harness.session_lifecycle import SessionLifecycle
from learning_os.harness.imported_session import ImportedSession


class PolicyError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def canonical_instruction(action, hint="none"):
    if action == "hint":
        return {"H0": "Pense de novo.", "H1": "Considere a relação entre os ângulos.",
                "H2": "Use a relação entre theta e o ângulo reportado pelo difratômetro.",
                "H3": "Recalcule o dobro de theta.", "H4": "Refaça a multiplicação de theta por dois.",
                "reveal": "Solução revelada.", "none": "Pense de novo."}[hint]
    return {"retry": "Apresente sua nova conta.", "stop": "Encerre esta tentativa.",
            "attempt": "Apresente sua tentativa com fórmulas e conta."}[action]


def _dump(data):
    return json.dumps(data, ensure_ascii=False, sort_keys=True, allow_nan=False)


class Harness(ImportedSession, SessionLifecycle):
    def __init__(self, path):
        self._store = Store(path)

    def close(self):
        self._store.close()

    def begin(self, target, session_id):
        """Trusted host prepares a source-free exercise; never exposed as a model tool."""
        if not isinstance(target, Target) or not isinstance(session_id, str) or not session_id.strip():
            raise ContractError("invalid exercise")
        self._catalog_begin(session_id)
        with self._store.transaction() as db:
            existing = db.execute("SELECT target_json FROM exercises WHERE session_id=?", (session_id,)).fetchone()
            encoded = _dump(asdict(target))
            if existing:
                if existing[0] != encoded:
                    raise PolicyError("session_already_bound")
                return
            if db.execute("SELECT 1 FROM exercises WHERE target_id=? AND item_id=?", (target.target_id, target.item_id)).fetchone():
                raise PolicyError("item_already_bound_resume_existing_exercise")
            db.execute("INSERT INTO exercises(session_id,target_id,item_id,target_json,phase,hint_level,source_visibility) VALUES(?,?,?,?,?,?,?)",
                       (session_id, target.target_id, target.item_id, encoded, "ClosedAttempt", "none", "hidden"))

    def _exercise(self, db, session_id):
        row = db.execute("SELECT * FROM exercises WHERE session_id=?", (session_id,)).fetchone()
        if not row:
            raise PolicyError("unknown_session")
        return dict(row)

    @staticmethod
    def _attempt(row):
        if row is None:
            return None
        data = dict(row)
        data["values"] = json.loads(data.pop("values_json"))
        data["verification"] = json.loads(data.pop("verification_json"))
        data["unaided"] = bool(data["unaided"])
        data["eligible"] = bool(data["eligible"])
        return data

    def state(self, session_id):
        with self._store.lock:
            db = self._store.db
            state = self._exercise(db, session_id)
            state["target"] = json.loads(state.pop("target_json"))
            state["slots"] = dict(db.execute("SELECT name,attempt_id FROM slots WHERE session_id=?", (session_id,)).fetchall())
            state["stopped"] = bool(state["stopped"])
            state["mastered"] = (state["target"]["retention"] == "fluente" and
                                  set(state["target"]["required_slots"]).issubset(state["slots"]))
            return state

    def attempt(self, attempt_id):
        with self._store.lock:
            return self._attempt(self._store.db.execute("SELECT * FROM attempts WHERE id=?", (attempt_id,)).fetchone())

    def attempts(self, session_id):
        with self._store.lock:
            return [self._attempt(row) for row in self._store.db.execute("SELECT * FROM attempts WHERE session_id=? ORDER BY rowid", (session_id,))]

    def _new_attempt(self, db, exercise, parent=None):
        count = db.execute("SELECT count(*) FROM attempts WHERE session_id=?", (exercise["session_id"],)).fetchone()[0]
        identity = f'{exercise["session_id"]}:attempt:{count + 1}'
        db.execute("INSERT INTO attempts(id,session_id,parent_id,kind,status,production,values_json,hint_level,source_visibility,verification_json) VALUES(?,?,?,?,?,?,?,?,?,?)",
                   (identity, exercise["session_id"], parent, "retry" if parent else "initial", "incomplete", "", "{}",
                    exercise["hint_level"], "hidden", "{}"))
        db.execute("UPDATE exercises SET current_attempt=? WHERE session_id=?", (identity, exercise["session_id"]))
        self._attach_attempt_role(db,exercise,identity,parent)
        return identity

    def submit(self, session_id, turn_id, raw_json):
        """Capture original learner input with runtime-owned ids. Tool args cannot call this."""
        if not isinstance(turn_id, str) or not turn_id.strip():
            raise ContractError("missing runtime turn identity")
        submission = self.domain_pack(session_id).parse_submission(raw_json)
        encoded = _dump(asdict(submission))
        with self._store.transaction() as db:
            exercise = self._exercise(db, session_id)
            replay = db.execute("SELECT raw_json,response_json FROM submissions WHERE session_id=? AND turn_id=?", (session_id, turn_id)).fetchone()
            if replay:
                if replay[0] != encoded:
                    raise PolicyError("conflicting_input_replay")
                return json.loads(replay[1])
            if exercise["stopped"] or exercise["phase"] != "ClosedAttempt":
                raise PolicyError("learner_input_not_authorized")
            if db.execute('SELECT 1 FROM session_details WHERE session_id=?',(session_id,)).fetchone():
                self._persisted_source_boundary(db,session_id)
            identity = exercise["current_attempt"] or self._new_attempt(db, exercise)
            attempt = self._attempt(db.execute("SELECT * FROM attempts WHERE id=?", (identity,)).fetchone())
            if attempt["status"] != "incomplete":
                raise PolicyError("attempt_already_finalized")
            own_values = {**attempt["values"], **submission.values}
            effective = dict(own_values)
            if attempt["parent_id"]:
                parent = self._attempt(db.execute("SELECT * FROM attempts WHERE id=?", (attempt["parent_id"],)).fetchone())
                # Inherited numbers explain numeric repair only; they never qualify as fresh production.
                effective = {**parent["values"], **own_values}
            result = self.domain_verify(session_id,effective)
            # Empty retry input is still pending even if inherited values were correct.
            status = result.status if own_values else "incomplete"
            production = (attempt["production"] + "\n" + submission.production).strip()
            if self.domain_pack(session_id).representation=='three_addend_equality':
                # Incomplete production can be completed without changing identity.
                candidate=submission.production if '=' in submission.production else production
                result=self.domain_verify(session_id,effective,candidate)
                status=result.status if own_values else 'incomplete'
            representation=self.domain_pack(session_id).representation
            if representation in ('bounded_addend_equality','constant_speed_equality','trusted_reference_trace'):
                result=self.domain_verify(session_id,effective,submission.production)
                status=result.status if own_values else 'incomplete'
            formatted='=' in production or representation=='trusted_reference_trace'
            if attempt["kind"] == "initial" and not formatted:
                status = "incomplete"  # missing formula/work is a format gap, not a diagnosed error
            unaided = (attempt["hint_level"] in ("none", "H0") and attempt["source_visibility"] == "hidden"
                       and not self.prior_challenge_assistance(session_id))
            eligible = (status == "correct" and unaided and attempt["kind"] == "initial" and
                        len(own_values) == len(self.quantities(session_id)) and formatted
                        and not self.answer_exposed(session_id))
            db.execute("UPDATE attempts SET production=?,values_json=?,status=?,verification_json=?,unaided=?,eligible=? WHERE id=?",
                       (production, _dump(own_values), status, _dump(asdict(result)), int(unaided), int(eligible), identity))
            if status != "incomplete":
                db.execute("UPDATE exercises SET phase='Diagnose' WHERE session_id=?", (session_id,))
            target = json.loads(exercise["target_json"])
            self._record_slot(db,session_id,identity,eligible,status)
            snapshot = self._attempt(db.execute("SELECT * FROM attempts WHERE id=?", (identity,)).fetchone())
            db.execute("INSERT INTO submissions VALUES(?,?,?,?,?)", (session_id, turn_id, encoded, identity, _dump(snapshot)))
            db.execute('DELETE FROM drafts WHERE session_id=?',(session_id,))
            return snapshot

    def _validate(self, db, session_id, turn_id, payload, *, template=False):
        exercise = self._exercise(db, session_id)
        if not turn_id or exercise["stopped"]:
            raise PolicyError("session_not_authorized")
        if db.execute("SELECT 1 FROM accepted_turns WHERE session_id=? AND turn_id=?", (session_id, turn_id)).fetchone():
            raise PolicyError("second_tutor_turn")
        try:
            turn = TutorTurn.parse(payload)
        except ContractError as exc:
            raise PolicyError("invalid_turn") from exc
        if turn.phase != exercise["phase"]:
            raise PolicyError("wrong_phase")
        self._validate_complete_turn(db, session_id, turn)
        allowed = {"ClosedAttempt": {"stop"}, "Diagnose": {"hint", "stop"}, "Intervene": {"retry", "stop"}}
        if turn.action_kind not in allowed.get(exercise["phase"], set()):
            raise PolicyError("forbidden_transition")
        attempt = self._attempt(db.execute("SELECT * FROM attempts WHERE id=?", (exercise["current_attempt"],)).fetchone())
        if turn.action_kind in ("hint", "retry"):
            if not attempt or attempt["status"] != "incorrect" or turn.diagnosis is None:
                raise PolicyError("intervention_requires_failed_attempt_and_diagnosis")
        if turn.hint_level == "reveal":
            raise PolicyError("early_reveal")
        if turn.action_kind == "hint" and turn.hint_level == "none":
            raise PolicyError("hint_requires_level")
        if turn.action_kind != "hint" and turn.hint_level != exercise["hint_level"]:
            raise PolicyError("assistance_mismatch")
        if HINTS.index(turn.hint_level) < HINTS.index(exercise["hint_level"]):
            raise PolicyError("assistance_downgrade")
        if any(word in turn.instruction.lower() for word in ("fluente", "mastery", "43.36", "43,36", "0.2087", "0,2087", "21.68", "21,68")):
            raise PolicyError("forbidden_output")
        canonical = self.canonical(session_id,turn.action_kind, turn.hint_level)
        if not template and turn.instruction != canonical:
            raise PolicyError("noncanonical_instruction")
        return replace(turn, instruction=canonical, source_visibility="hidden", internal_notes=""), exercise

    def validate(self, session_id, turn_id, payload):
        with self._store.lock:
            return self._validate(self._store.db, session_id, turn_id, payload)[0]

    def _resolve(self, db, session_id, turn_id, payload):
        try:
            return self._validate(db, session_id, turn_id, payload)
        except PolicyError as exc:
            self._exercise(db, session_id)
            db.execute("INSERT INTO violations VALUES(?,?,1,?) ON CONFLICT(session_id,turn_id) DO UPDATE SET count=count+1,last_code=excluded.last_code", (session_id, turn_id, exc.code))
            count = db.execute("SELECT count FROM violations WHERE session_id=? AND turn_id=?", (session_id, turn_id)).fetchone()[0]
            if count >= 2 and exc.code == "noncanonical_instruction":
                return self._validate(db, session_id, turn_id, payload, template=True)
            if count >= 2:
                db.execute("UPDATE exercises SET stopped=1 WHERE session_id=?", (session_id,))
            return TurnDecision("ended" if count >= 2 else "regenerate", error=exc.code), None

    def prepare_proposal(self, session_id, turn_id, payload, *, request=None, scope=None):
        """Guard preview. May count a violation; never commits an accepted action."""
        with self._store.transaction() as db:
            self._check_request(session_id, request, scope, turn_id, payload)
            return self._resolve(db, session_id, turn_id, payload)[0]

    def propose(self, session_id, turn_id, payload, *, request=None, scope=None):
        """Authorized proposal processing. Slot writes are deliberately absent here."""
        with self._store.transaction() as db:
            self._check_request(session_id, request, scope, turn_id, payload)
            turn, exercise = self._resolve(db, session_id, turn_id, payload)
            if isinstance(turn, TurnDecision):
                return turn
            if turn.action_kind == "hint":
                db.execute("UPDATE exercises SET phase='Intervene',hint_level=? WHERE session_id=?", (turn.hint_level, session_id))
                db.execute("UPDATE attempts SET diagnosis=? WHERE id=?", (turn.diagnosis, exercise["current_attempt"]))
                if db.execute('SELECT version FROM metadata').fetchone()[0]==5:
                    db.execute('INSERT INTO attempt_assistance VALUES(?,?,?)',(exercise['current_attempt'],turn_id,turn.hint_level))
            elif turn.action_kind == "retry":
                self._new_attempt(db, exercise, parent=exercise["current_attempt"])
                db.execute("UPDATE exercises SET phase='ClosedAttempt' WHERE session_id=?", (session_id,))
            else:
                db.execute("UPDATE exercises SET stopped=1 WHERE session_id=?", (session_id,))
            db.execute("INSERT INTO accepted_turns VALUES(?,?,?,?)", (session_id, turn_id, turn.instruction, turn.action_kind))
            return TurnDecision("accepted", instruction=turn.instruction)

    def _check_request(self, session_id, request, scope=None, turn_id=None, payload=None):
        if scope is not None:
            from learning_os.harness.diagnostic_scope import DiagnosticScope
            if type(scope) is not DiagnosticScope or request is None:raise PolicyError('diagnostic_scope_not_authorized')
            scope.check(self,session_id,turn_id,request,payload)
            return
        if request is not None:
            from learning_os.harness.domain_binding import assert_current_request
            assert_current_request(self, session_id, request)

    def accepted_instruction(self, session_id, turn_id):
        with self._store.lock:
            row = self._store.db.execute("SELECT instruction FROM accepted_turns WHERE session_id=? AND turn_id=?", (session_id, turn_id)).fetchone()
            return row[0] if row else None

    def request_schedule(self, session_id):
        self.state(session_id)
        raise PolicyError("schedule_outside_slice")

    def context(self, session_id):
        state = self.state(session_id)
        attempt = self.attempt(state["current_attempt"]) if state["current_attempt"] else None
        # No production, raw transcript, reference numbers, sources, synthesis, or notes.
        return _dump({"target": state["target"]["instruction"], "phase": state["phase"],
                      "source_visibility": "hidden", "hint_level": state["hint_level"],
                      "slots": list(state["slots"]), "attempt_status": attempt["status"] if attempt else None,
                      "checks": attempt["verification"].get("checks", {}) if attempt else {},
                      "missing": attempt["verification"].get("missing", []) if attempt else [],
                      "diagnosis": attempt["diagnosis"] if attempt else None})
