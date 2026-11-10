"""Trusted contracts only; no provider, executable document or learner code."""
import json
import unittest
from dataclasses import FrozenInstanceError, asdict

from learning_os.domains.registry import get_pack, registered_packs
from learning_os.harness.contracts import ContractError, ponder_target
from learning_os.domains import arithmetic, crystallography
from learning_os.harness.policy import canonical_instruction


class DomainPackageTests(unittest.TestCase):
    def test_exactly_two_trusted_versions_no_programming(self):
        self.assertEqual([(p.domain_id,p.version) for p in registered_packs()],
                         [('crystallography_v1',1),('integer_addition_v1',1)])
        for key,version in [('python',1),('os',1),('integer_addition_v1',2),
                            ('integer_addition_v1',True),('integer_addition_v1','1')]:
            with self.subTest(key=key,version=version), self.assertRaises(ContractError):get_pack(key,version)

    def test_registry_and_descriptors_are_immutable(self):
        pack=get_pack('integer_addition_v1',1)
        with self.assertRaises((FrozenInstanceError,AttributeError)):pack.version=2
        descriptor=pack.descriptor()
        descriptor['input_fields'][0]['name']='mastery'
        self.assertEqual(pack.descriptor()['input_fields'][0]['name'],'total_matches')
        self.assertEqual(len(pack.contract_hash),64)
        self.assertEqual(pack.contract_hash,get_pack('integer_addition_v1',1).contract_hash)

    def test_target_and_slots_are_unchanged(self):
        self.assertEqual(get_pack('crystallography_v1',1).target(),ponder_target())
        self.assertEqual(get_pack('integer_addition_v1',1).target(),arithmetic.target())

    def test_arithmetic_verification_is_exact_existing_oracle(self):
        pack=get_pack('integer_addition_v1',1)
        for values,work in [({},None),({'total_matches':13},'5+7+2=13'),
                            ({'total_matches':14},'7+2+5=14'),({'total_matches':14},'14=14'),
                            ({'total_matches':14},'pending')]:
            self.assertEqual(asdict(pack.verify(values,work)),asdict(arithmetic.verify(values,work)))
        for value in [True,14.0,'14.0','-1',None,1000001]:
            with self.assertRaises(ContractError):pack.verify({'total_matches':value})

    def test_ponder_verification_keeps_tolerances_and_numeric_scope(self):
        pack=get_pack('crystallography_v1',1)
        for values in [{},{'two_theta_deg':41.361},{'two_theta_deg':43.361},
                       {'dhkl_nm':'0.2087','theta_deg':'21.68','two_theta_deg':'43.36'}]:
            self.assertEqual(asdict(pack.verify(values,'uninterpreted work')),
                             asdict(crystallography.verify(values)))
        self.assertIn('conceptual_understanding_not_verified',pack.descriptor()['limitations'])

    def test_foreign_fields_and_forged_mastery_rejected(self):
        for name,values in [('integer_addition_v1',{'theta_deg':1}),
                            ('crystallography_v1',{'total_matches':14}),
                            ('integer_addition_v1',{'mastery':True})]:
            with self.assertRaises(ContractError):get_pack(name,1).verify(values)

    def test_canonical_instructions_keep_existing_text_and_levels(self):
        arithmetic_pack=get_pack('integer_addition_v1',1)
        self.assertEqual(arithmetic_pack.canonical('hint','H1'),arithmetic.H1)
        for hint in ['H0','H2','H3','H4','reveal']:
            with self.assertRaises(ContractError):arithmetic_pack.canonical('hint',hint)
        for hint in ['H0','H1','H2','H3','H4']:
            self.assertEqual(get_pack('crystallography_v1',1).canonical('hint',hint),canonical_instruction('hint',hint))
        for pack in registered_packs():
            with self.assertRaises(ContractError):pack.canonical('reveal','reveal')
            with self.assertRaises(ContractError):pack.canonical('hint','invented')
            self.assertEqual(pack.canonical('stop'),canonical_instruction('stop'))

    def test_descriptors_contain_no_oracle_or_instruction_text(self):
        for pack in registered_packs():
            wire=json.dumps(pack.descriptor(),ensure_ascii=False)
            for secret in ['0.2087','21.68','43.36','_REFERENCE','_TOLERANCE',arithmetic.H1]:
                self.assertNotIn(secret,wire)
            self.assertFalse(hasattr(pack,'write_mastery'))
            self.assertFalse(hasattr(pack,'transition'))

    def test_strict_submission_contract_uses_existing_numeric_validation(self):
        pack=get_pack('integer_addition_v1',1)
        raw=json.dumps({'production':'5+7+2=14','values':{'total_matches':'14'}})
        submission=pack.parse_submission(raw)
        self.assertEqual(submission.values,{'total_matches':'14'})
        for data in [ {'production':'work','values':{},'mastery':True},
                      {'production':'work','values':{'theta_deg':1}},
                      {'production':'work','values':{'total_matches':True}},
                      {'production':'work','values':{'total_matches':'14.0'}}]:
            with self.assertRaises(ContractError):pack.parse_submission(json.dumps(data))
        with self.assertRaises(ContractError):pack.parse_submission('{"production":"x","production":"y","values":{}}')

    def test_input_schema_has_only_the_domain_fields_and_no_mastery_writer(self):
        for pack in registered_packs():
            schema=pack.submission_schema()
            self.assertFalse(schema['additionalProperties'])
            self.assertEqual(set(schema['required']),{'production','values'})
            self.assertFalse(schema['properties']['values']['additionalProperties'])
            self.assertEqual(set(schema['properties']['values']['properties']),{f.name for f in pack.input_fields})
            schema['properties']['values']['properties']['mastery']={}
            self.assertNotIn('mastery',pack.submission_schema()['properties']['values']['properties'])

    def test_contract_hash_binds_the_package_implementation_not_only_metadata(self):
        from pathlib import Path
        from unittest.mock import patch
        pack=get_pack('integer_addition_v1',1);before=pack.contract_hash
        original=Path.read_bytes
        def changed(path):
            value=original(path)
            return value+b'\n# SYNTHETIC changed implementation' if path.name=='packs.py' else value
        with patch.object(Path,'read_bytes',changed):self.assertNotEqual(pack.contract_hash,before)


if __name__=='__main__':unittest.main()
