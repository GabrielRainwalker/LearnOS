"""Inactive trusted package extensions: deterministic checks, no execution."""
import json
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.domains.extended_packs import build_pack
from learning_os.harness.contracts import ContractError


def spec(domain='integer_addition_v2',**parameters):
    defaults={'integer_addition_v2':{'operands':[3,8]},
        'uniform_motion_v1':{'speed_m_s':3,'duration_s':4},
        'python_trace_v1':{'start':2,'increments':[3,4]}}
    return {'domain_id':domain,'version':2 if domain=='integer_addition_v2' else 1,
            'logical_id':'synthetic-example','retention':'consultar','parameters':parameters or defaults[domain]}


class ExtendedPackTests(unittest.TestCase):
    def test_addition_checks_exact_operands_and_learner_equality(self):
        pack=build_pack(spec())
        self.assertEqual(pack.verify({'total':'11'},'3 + 8 = 11').status,'correct')
        self.assertEqual(pack.verify({'total':'10'},'8 + 3 = 10').checks,{'total':False,'representation':True})
        self.assertFalse(pack.verify({'total':'11'},'4 + 7 = 11').checks['representation'])
        self.assertEqual(pack.verify({},'3 + 8 =').status,'incomplete')

    def test_integer_bounds_types_and_schema_are_strict(self):
        pack=build_pack(spec())
        for value in (True,-1,1.0,'1e1','NaN','1000001',None,[],{}):
            with self.subTest(value=value),self.assertRaises(ContractError):pack.verify({'total':value})
        for parameters in ({'operands':[True,2]},{'operands':[]},{'operands':[1]*7},
                {'operands':[900000,900000]},{'operands':[3,8],'gold':11}):
            with self.assertRaises(ContractError):build_pack(spec(**parameters))

    def test_uniform_motion_is_exact_and_checks_work_and_units(self):
        pack=build_pack(spec('uniform_motion_v1'))
        self.assertEqual(pack.verify({'distance_m':'12'},'distance = 3 * 4 = 12 m').status,'correct')
        self.assertEqual(pack.verify({'distance_m':'13'},'distance = 3 * 4 = 13 m').checks,
                         {'distance_m':False,'representation':True})
        self.assertFalse(pack.verify({'distance_m':'12'},'distance = 3 * 4 = 12 km').checks['representation'])
        self.assertEqual(pack.verify({'distance_m':'12'},'continuing work').status,'incomplete')

    def test_trace_is_prediction_of_trusted_reference_without_running_any_code(self):
        pack=build_pack(spec('python_trace_v1'))
        with patch('builtins.eval',side_effect=AssertionError('no eval')), \
             patch('subprocess.Popen',side_effect=AssertionError('no process')):
            self.assertEqual(pack.verify({'trace':'5,9'},'Minha previsão: 5, 9').status,'correct')
            self.assertEqual(pack.verify({'trace':'5,8'},'Minha previsão: 5, 8').status,'incorrect')
        self.assertEqual(pack.descriptor()['verification_scope'],'trusted_reference_trace_prediction_only')
        self.assertIn('for increment in [3, 4]:',pack.public_parameters()['reference_code'])
        self.assertFalse(pack.descriptor()['learner_code_execution'])

    def test_learner_code_is_never_a_trace_or_executable_field(self):
        pack=build_pack(spec('python_trace_v1'))
        for value in ('__import__("os").system("x")','5;9','[5,9]','5,9,10',True,[5,9]):
            with self.subTest(value=value),self.assertRaises(ContractError):pack.verify({'trace':value})
        for raw in ({'production':'code','values':{'trace':'5,9'},'execute':True},
                    {'production':'code','values':{'code':'print(9)'}}):
            with self.assertRaises(ContractError):pack.parse_submission(json.dumps(raw))

    def test_partial_trace_is_incomplete_without_diagnosed_error_or_assistance(self):
        pack=build_pack(spec('python_trace_v1'))
        for partial in ('5','8'):
            result=pack.verify({'trace':partial},'Ainda pensando')
            self.assertEqual(result.status,'incomplete')
            self.assertEqual(result.checks,{})
            self.assertEqual(result.missing,('trace',))

    def test_no_extra_configuration_or_invented_hint_can_expand_authority(self):
        for values in ({**spec(),'gold':11},{**spec(),'hint_H1':'reveal'},
                       {**spec(),'version':True},{**spec(),'domain_id':'os.system'},
                       {**spec(),'retention':'automatic_mastery'}):
            with self.assertRaises(ContractError):build_pack(values)
        pack=build_pack(spec())
        for action,hint in (('hint','H2'),('reveal','none'),('execute','none'),('hint','none')):
            with self.assertRaises(ContractError):pack.canonical(action,hint)
        self.assertEqual(pack.supported_hint_levels,('H1',))

    def test_frozen_parameters_and_fresh_descriptors_cannot_be_mutated(self):
        original=spec();pack=build_pack(original);before=pack.contract_hash
        original['parameters']['operands'][0]=99
        view=pack.public_parameters();view['operands'][0]=200
        self.assertEqual(pack.verify({'total':'11'},'3 + 8 = 11').status,'correct')
        self.assertEqual(pack.contract_hash,before)
        changed=build_pack(spec(operands=[3,9]));self.assertNotEqual(changed.contract_hash,before)

    def test_legacy_registry_and_verifiers_remain_unchanged_and_inactive(self):
        import hashlib
        from learning_os.domains.registry import get_pack
        baseline=json.loads(Path('docs/setup/learning-os-7cd-runs/19f3010f12d445b58b532fb90246cfe5/report.json').read_text())['changed_code_manifest']
        for name in ('contracts.py','registry.py','packs.py','arithmetic.py','crystallography.py'):
            path=Path('learning_os/domains')/name
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),baseline[path.as_posix()])
        for domain in ('integer_addition_v2','uniform_motion_v1','python_trace_v1'):
            with self.assertRaises(ContractError):get_pack(domain,1)


if __name__=='__main__':unittest.main()
