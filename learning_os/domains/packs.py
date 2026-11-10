"""Adapters for the two existing fixtures. Their verifiers are unchanged."""
import hashlib
from dataclasses import asdict, dataclass
from pathlib import Path

from learning_os.domains import arithmetic, crystallography
from learning_os.domains.contracts import InputField
from learning_os.harness.contracts import ContractError, LearnerSubmission, ponder_target
from learning_os.harness.evidence import encoded


@dataclass(frozen=True)
class RegisteredPack:
    domain_id: str
    version: int
    input_fields: tuple[InputField, ...]
    supported_hint_levels: tuple[str, ...]
    activity_type: str
    representation: str
    provenance: str

    def target(self):
        return arithmetic.target() if self.domain_id == 'integer_addition_v1' else ponder_target()

    def verify(self, values, production=None):
        if self.domain_id == 'integer_addition_v1':
            return arithmetic.verify(values, production)
        return crystallography.verify(values)

    def submission_schema(self):
        number = ({'oneOf': [{'type':'integer','minimum':0,'maximum':1000000},
                            {'type':'string','pattern':r'^(?:0|[1-9][0-9]{0,5}|1000000)$'}]}
                  if self.domain_id == 'integer_addition_v1' else
                  {'oneOf':[{'type':'number','minimum':-1e12,'maximum':1e12},
                            {'type':'string','maxLength':80}]})
        # Fresh JSON shapes; callers cannot mutate registry-owned capabilities.
        import copy
        return {'type':'object','additionalProperties':False,'required':['production','values'],
                'properties':{'production':{'type':'string','minLength':1,'maxLength':8000,'pattern':r'\S'},
                    'values':{'type':'object','additionalProperties':False,
                              'properties':{field.name:copy.deepcopy(number) for field in self.input_fields}}}}

    def parse_submission(self, raw):
        submission = LearnerSubmission.parse(raw, quantities=tuple(field.name for field in self.input_fields))
        self.verify(submission.values)  # exact existing numeric parser, no LLM
        return submission

    def canonical(self, action, hint='none'):
        if action not in ('attempt', 'hint', 'retry', 'stop') or hint not in ('none', *self.supported_hint_levels):
            raise ContractError('unsupported_domain_instruction')
        if action == 'hint' and hint not in self.supported_hint_levels:
            raise ContractError('unsupported_domain_instruction')
        if self.domain_id == 'integer_addition_v1':
            if action == 'hint': return arithmetic.H1
            if action == 'attempt': return 'Apresente sua soma e o total de fósforos.'
        # Reuse the existing canonical catalogue; no new hint or transition.
        from learning_os.harness.policy import canonical_instruction
        return canonical_instruction(action, hint)

    def descriptor(self):
        """Capability metadata only, not closed-attempt operational context."""
        target = self.target()
        return {'domain_id': self.domain_id, 'version': self.version,
                'activity_types': [self.activity_type],
                'input_fields': [asdict(field) for field in self.input_fields],
                'submission_schema': self.submission_schema(),
                'representations': [self.representation],
                'verified_error_fields': [field.name for field in self.input_fields] +
                    (['representation'] if self.domain_id == 'integer_addition_v1' else []),
                'canonical_instruction_ids': ['attempt', 'retry', 'stop',
                    *['hint:' + hint for hint in self.supported_hint_levels]],
                'allowed_hint_levels': list(self.supported_hint_levels),
                'retention': target.retention, 'required_slots': list(target.required_slots),
                'provenance_requirement': self.provenance,
                'unsupported_behavior': 'existing_harness_safe_stop',
                'limitations': ['conceptual_understanding_not_verified',
                    'no_new_mastery_or_review_rules', 'fixture_only']}

    @property
    def contract_hash(self):
        verifier = 'arithmetic.py' if self.domain_id == 'integer_addition_v1' else 'crystallography.py'
        # This private binding includes existing canonical text, target and exact
        # verifier code. descriptor() never returns these instruction strings.
        value = {'descriptor': self.descriptor(), 'target': asdict(self.target()),
                 'verifier_sha256': hashlib.sha256(Path(__file__).with_name(verifier).read_bytes()).hexdigest(),
                 'implementation_sha256': {name:hashlib.sha256(Path(__file__).with_name(name).read_bytes()).hexdigest()
                     for name in ('contracts.py','packs.py','registry.py')},
                 'instructions': {identity: self.canonical('hint', identity[5:]) if identity.startswith('hint:')
                     else self.canonical(identity) for identity in self.descriptor()['canonical_instruction_ids']}}
        return hashlib.sha256(encoded(value).encode()).hexdigest()


def builtins():
    return (
        RegisteredPack('crystallography_v1', 1,
            tuple(InputField(name, 'bounded_decimal', unit) for name, unit in
                  [('dhkl_nm', 'nm'), ('theta_deg', 'degree'), ('two_theta_deg', 'degree')]),
            ('H0', 'H1', 'H2', 'H3', 'H4'), 'crystallography_numeric_fixture',
            'formulas_and_calculation', 'hash_bound_ponder_regression_spans'),
        RegisteredPack('integer_addition_v1', 1,
            (InputField('total_matches', 'bounded_nonnegative_integer', 'fósforos'),),
            ('H1',), 'integer_addition_fixture', 'three_addend_equality',
            'reviewed_pdf_statement_and_separate_translation'),
    )
