"""Actual installed AIAgent/SDK/HTTPS path with the revised financial decisions."""
import argparse
import json
import unittest
from pathlib import Path
from unittest.mock import patch
from learning_os.surface.m7_pricing import FinanceError
from learning_os.surface.m7_risk import (approved_policy, decision, confirmation,
    approve_offline, reserve_offline, consume_offline)
from tests.learning_os import m7_runtime_checks as prior
from tests.learning_os.m7_finance_fixture import NOW


class RiskRuntimeTests(prior.M7RuntimeTests):
    def authorize_financial(self,p,body,wire):
        risk=approved_policy()
        exception={'version':'synthetic-risk-integration-v1',
            'kind':'one_prospective_diagnostic_not_legacy_fourth_smoke',
            'history_sha256':self.history.identity,'proposal_sha256':p['binding_hash'],
            'risk_policy_sha256':risk['sha256'],'expires_at':NOW+250,
            'reviewer':'SYNTHETIC OWNER','historical_records_unchanged':True,'unresolved_override':False}
        value=decision(self.financial,p['ticket'],risk,exception,self.policy,wire)
        approve_offline(self.financial,p['ticket'],risk,exception,self.policy,wire,confirmation(value))
        reserve_offline(self.financial,p['ticket'],self.policy,wire)
        consume_offline(self.financial,p['ticket'],self.policy,wire)
        self.risk_decision=value

    def test_missing_individual_approval_stops_actual_sdk_request_before_upstream(self):
        def deny(p,body,wire): reserve_offline(self.financial,p['ticket'],self.policy,wire)
        with patch.object(self,'authorize_financial',side_effect=deny):
            self.assertFalse(self.run_action())
        self.assertEqual(self.peer.calls,[])
        self.assertEqual(self.financial.records(),[])
        self.assertIsNone(self.h.accepted_instruction('p','hint'))
        self.assertEqual(self.h.state('p')['slots'],{})

    def test_risk_policy_and_exception_persist_outside_model_context(self):
        self.assertTrue(self.run_action())
        wire=self.peer.calls[0]['wire'].decode('utf-8')
        for token in ('risk_acceptance','SYNTHETIC OWNER','prospective_exception','financial_risk'):
            self.assertNotIn(token,wire)
        self.assertFalse(self.risk_decision['real_authorization'])
        self.assertEqual(self.financial.status(self.proposal['ticket'])['status'],'uncertain')
        self.evidence={'risk_revision_actual_hermes_https':True,'real_kimi_calls':0,
            'individual_approval_bound':True,'invoice_guarantee_claimed':False}


def main():
    cli=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages'): cli.add_argument('--'+name,required=True)
    cli.add_argument('--test',action='append'); cli.add_argument('--report',type=Path)
    args=cli.parse_args(); prior.RUNTIME=(args.hermes_source,args.hermes_python,args.hermes_site_packages)
    suite=unittest.TestSuite(RiskRuntimeTests(n) for n in args.test) if args.test else unittest.defaultTestLoader.loadTestsFromTestCase(RiskRuntimeTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    if args.report: args.report.write_text(json.dumps({'tests':result.testsRun,'failures':len(result.failures),
        'errors':len(result.errors),'skips':len(result.skipped),'real_kimi_calls':0}),encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__': raise SystemExit(main())
