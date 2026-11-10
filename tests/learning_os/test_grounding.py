"""Source agreement is not truth or learner mastery; no model-authored proof."""
import unittest
import tempfile
from pathlib import Path
from learning_os.harness.grounding import assess,equivalent_equations,GroundingError


def evidence(identity='a',text='d = v * t',**changes):
    return {'id':identity,'source_id':identity,'source_hash':('a' if identity=='a' else 'b')*64,
        'verbatim':text,'modality':'equation','confidence':'high',**changes}


def link(identity='a',**changes):
    return {'evidence_id':identity,'anchor':'d = v * t','relation':'supports','author':'rule',**changes}


PAIR={'sources':['a','b'],'lineage':'independent','reason':'Explicit human review of distinct originals.','author':'human'}


class GroundingTests(unittest.TestCase):
    def test_verified_independent_equations_are_common_not_world_truth(self):
        out=assess('d=v*t',[evidence(),evidence('b')],[link(),link('b')],[PAIR])
        self.assertEqual(out,{'support_status':'common','support_strength':'strong','evidence_ids':['a','b'],
            'equivalence':{'a':'verified','b':'verified'},'meaning':'source_support_not_world_truth'})

    def test_equivalence_is_exact_bounded_algebra_without_eval(self):
        for a,b in [('x=y','2*x=2*y'),('x/2=y','x=2*y'),('a+b=c','b+a=c'),('x*x=4','x^2=4'),
                    ('-x^2=y','0-x*x=y')]:
            with self.subTest(a=a):self.assertTrue(equivalent_equations(a,b))
        for a,b in [('theta=angle','2*theta=angle'),('x^2=4','x=2'),('d=v*t','d=v+t'),('-x^2=y','x*x=y')]:
            with self.subTest(a=a):self.assertFalse(equivalent_equations(a,b))

    def test_unsupported_or_executable_text_never_becomes_equivalent(self):
        for value in ['__import__("os").system("whoami")','x/x=1','sin(theta)=y','x^999999999=1',
                      '2+2=4','x=NaN','x=1;print(1)','('*20+'x'+')'*20+'=y','x'*600+'=y']:
            with self.subTest(value=value):self.assertIsNone(equivalent_equations(value,value))

    def test_single_high_authority_source_cannot_be_common(self):
        out=assess('d=v*t',[evidence()],[link()],[])
        self.assertEqual(out['support_status'],'single_source')
        self.assertNotEqual(out['support_strength'],'strong')

    def test_unknown_derivative_and_copied_lineage_cannot_be_common(self):
        for lineage,expected in [('unknown','corroboration_unchecked'),('derivative','repeated_lineage')]:
            out=assess('d=v*t',[evidence(),evidence('b')],[link(),link('b')],[{**PAIR,'lineage':lineage}])
            self.assertEqual(out['support_status'],expected)
        out=assess('d=v*t',[evidence(),evidence('b',source_hash='a'*64)],[link(),link('b')],[PAIR])
        self.assertEqual(out['support_status'],'repeated_lineage')

    def test_missing_independence_reason_and_model_authored_independence_fail(self):
        for invalid in [{**PAIR,'reason':''},{**PAIR,'author':'model'},{**PAIR,'lineage':'presumed_independent'}]:
            with self.assertRaises(GroundingError):assess('d=v*t',[evidence(),evidence('b')],[link(),link('b')],[invalid])

    def test_model_prose_cannot_be_automatically_promoted(self):
        items=[evidence(modality='prose'),evidence('b',modality='prose')]
        out=assess('d=v*t',items,[link(author='model'),link('b',author='model')],[PAIR])
        self.assertEqual(out['support_status'],'corroboration_unchecked')
        self.assertEqual(out['equivalence'],{'a':'unverified','b':'unverified'})

    def test_missing_or_changed_anchor_and_forged_proof_are_rejected(self):
        for bad in [link(anchor='SOLUTION'),link(anchor=''),link(equivalence='verified'),link(relation='is_true')]:
            with self.assertRaises(GroundingError):assess('d=v*t',[evidence()],[bad],[])
        with self.assertRaises(GroundingError):assess('d=v*t',[evidence()],[link(),link()],[])

    def test_low_confidence_prevents_strong_and_failure_prevents_common(self):
        out=assess('d=v*t',[evidence(),evidence('b',confidence='low')],[link(),link('b')],[PAIR])
        self.assertEqual(out['support_status'],'common');self.assertEqual(out['support_strength'],'weak')
        out=assess('d=v*t',[evidence(),evidence('b',confidence='failed')],[link(),link('b')],[PAIR])
        self.assertEqual(out['support_status'],'extract_incomplete')

    def test_contradiction_is_visible_without_averaging_or_selecting_a_source(self):
        out=assess('d=v*t',[evidence(),evidence('b')],[link(),link('b',relation='contradicts')],[PAIR])
        self.assertEqual(out['support_status'],'conflict');self.assertEqual(out['evidence_ids'],['a','b'])

    def test_figure_cannot_support_text_and_missing_visual_remains_unresolved(self):
        with self.assertRaises(GroundingError):assess('d=v*t',[evidence(modality='figure')],[link()],[])
        out=assess('d=v*t',[evidence()],[link()],[],requires_visual=True)
        self.assertEqual(out['support_status'],'visual_unresolved')

    def test_unverified_expression_and_mentions_cannot_create_common(self):
        out=assess('d=v*t',[evidence(),evidence('b',text='d = v + t')],
                   [link(),link('b',anchor='d = v + t')],[PAIR])
        self.assertEqual(out['support_status'],'corroboration_unchecked')
        out=assess('d=v*t',[evidence(),evidence('b')],[link(relation='mentions'),link('b',relation='mentions')],[PAIR])
        self.assertEqual(out['support_status'],'ambiguous')


class GroundingReadingTests(unittest.TestCase):
    def setUp(self):
        from learning_os.harness.policy import Harness
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-grounding-reading-');self.addCleanup(self.temp.cleanup)
        self.h=Harness(Path(self.temp.name)/'learning-os.sqlite3');self.addCleanup(self.h.close)
        self.h.begin_complete('s')

    def test_authorized_reading_distinguishes_original_from_synthesis_and_never_writes_mastery(self):
        before=self.h.state('s');view=self.h.source_view('s')
        self.assertEqual(len(view['synthesis']),2)
        for claim in view['synthesis']:
            self.assertEqual(claim['support_status'],'single_source')
            self.assertEqual(claim['layer'],'registered_source_synthesis')
            self.assertEqual(claim['meaning'],'source_support_not_world_truth')
        self.assertEqual(self.h.state('s'),before);self.assertEqual(self.h.attempts('s'),[])

    def test_source_closure_also_hides_synthesis_and_does_not_add_model_context(self):
        from learning_os.harness.session_lifecycle import _ClosureProof
        from learning_os.surface.projection import build_request
        token=self.h.revoke_source('s','close');self.h.start_closed('s','close',_ClosureProof(token))
        with self.assertRaises(ValueError):self.h.source_view('s')
        from tests.learning_os.test_harness import FIXTURE
        import json
        self.h.submit('s','attempt',json.dumps(FIXTURE['initial']))
        body=json.dumps(build_request(self.h,'s'))
        for forbidden in ('synthesis','single_source','equivalence','source_support_not_world_truth','nλ'):
            self.assertNotIn(forbidden,body)

    def test_stored_common_label_cannot_promote_evidence_and_source_tampering_is_refused(self):
        from learning_os.harness.grounding import public_view
        ids=[e['id'] for e in self.h.source_view('s')['evidence']]
        self.h._store.db.execute("UPDATE source_claims SET support_status='common'")
        self.assertTrue(all(c['support_status']=='single_source' for c in public_view(self.h._store,ids)))
        with self.assertRaises(ValueError):self.h.source_view('s')


if __name__=='__main__':unittest.main()
