"""Supplementary positive UAT after actual offline release issuance.

Runs the real desktop admission, DPAPI release, app permit, harness, Edge owner
and Hermes/HTTPS mock. Only the coordinator's test driver/headless presentation
is selected; release verification, runtime, journal and policy are never mocked.
This is automated evidence, not human acceptance or live-provider certification.
"""
import json
import queue
import tempfile
import threading
import time
import uuid
from pathlib import Path
from unittest.mock import patch
import tkinter as tk

from learning_os.surface.projection import PROJECT
from learning_os.app import desktop
from learning_os.app.profiles import propose_profile, create_profile
from learning_os.surface.catalog_browser import CatalogBrowserCoordinator
from learning_os.surface.instruction_certification import historical_integrity
from learning_os.surface.run_evidence import digest
from tests.learning_os.socket_output_witness import attach
from tests.learning_os.test_harness import FIXTURE


def main():
    evidence=PROJECT/'docs/setup/learning-os-v1-release-uat'/uuid.uuid4().hex
    evidence.mkdir(parents=True)
    print('SEALED RELEASE UAT '+str(evidence),flush=True)
    started=time.perf_counter()
    history=historical_integrity()
    parent=tk.Tk()
    parent.withdraw()
    records=[]
    checks=[]
    certification_guard=patch('learning_os.app.certification.certify',
        side_effect=AssertionError('ordinary_startup_must_not_execute_development_certification'))
    forbidden_certification=certification_guard.start()
    try:
        began=time.perf_counter()
        authority=desktop.load_release_with_status(parent)
        load_seconds=round(time.perf_counter()-began,3)
        with tempfile.TemporaryDirectory(prefix='learning-os-positive-release-') as temporary:
            proposal=propose_profile(Path(temporary)/'.learning-os-app-state','Synthetic sealed release acceptance')
            profile=create_profile(proposal,proposal.confirmation,schema_version=5)
            captured=queue.Queue()
            errors=[]
            model_calls=[]
            stop=threading.Event()
            def factory(surface,paths,**kwargs):
                attach(surface)
                coordinator=CatalogBrowserCoordinator(surface,paths,headless=True,
                    driver=PROJECT/'tests/learning_os/exercise_catalog_driver.cjs')
                original=coordinator.start
                def start():
                    value=original()
                    captured.put(value)
                    return value
                coordinator.start=start
                return coordinator
            def exercise(index):
                coordinator=None
                try:
                    deadline=time.monotonic()+360
                    while coordinator is None and not stop.is_set() and time.monotonic()<deadline:
                        try:coordinator=captured.get(timeout=.2)
                        except queue.Empty:pass
                    if coordinator is None:raise RuntimeError('sealed_startup_not_ready')
                    surface=coordinator.surface
                    def command(action,**data):
                        owner=coordinator.owner
                        owner.send(json.dumps({'action':action,**data}))
                        if action in ('select','start'):
                            deadline=time.monotonic()+75
                            while coordinator.owner is owner and not coordinator.failures and time.monotonic()<deadline:
                                time.sleep(.05)
                            assert not coordinator.failures and coordinator.owner is not owner and owner.closed
                            assert owner.evidence['normal_close_ack'] and owner.evidence['handles_released']
                            assert owner.evidence['remaining_pids']==[]
                            checks.append('actual_closure_'+action)
                            return
                        reply=owner.wait_event('checked',60)
                        assert reply['checks']
                        checks.extend(reply['checks'])
                    if index==0:
                        command('select',exercise='ponder-item-1',entry='practice')
                        command('practice')
                        command('start')
                        command('submit',data={'production':'d = pending','values':{'dhkl_nm':'0,2087'}},status='incompleta')
                        command('save',data={'production':'SEALED_RELEASE_SAVED_DRAFT','values':{'theta_deg':'21,68'}})
                        command('reload')
                        records.append({'attempt':surface.session.harness.state('p')['current_attempt'],'draft_saved':True})
                    else:
                        command('view',domain='p',production='SEALED_RELEASE_SAVED_DRAFT',phase='ClosedAttempt')
                        assert surface.session.harness.state('p')['current_attempt']==records[0]['attempt']
                        checks.append('sealed_ordinary_restart_same_attempt')
                        identity=surface.session.session.snapshot()['request_id']
                        began=time.perf_counter()
                        command('begin_submit',data=FIXTURE['initial'])
                        # Observe the same durable operation, never POST a replay.
                        # This bounds supplementary observation of full installed-byte
                        # admission plus the existing worker; production deadlines stay
                        # untouched and no timeout can trigger a second generation.
                        deadline=time.monotonic()+180
                        while surface.session.session.operation_status(identity)['status']!='done':
                            if time.monotonic()>=deadline:raise RuntimeError('sealed_operation_not_committed')
                            time.sleep(.2)
                        command('view',domain='p',phase='Intervene')
                        records.append({'sealed_generation_seconds':round(time.perf_counter()-began,3)})
                        command('continue',hint='H2')
                        command('submit',data=FIXTURE['correction'],status='Verificação numérica aceita')
                        command('finish')
                        assert surface.session.harness.complete_summary('p')['result']=='assisted_correction'
                        assert surface.session.harness.state('p')['slots']=={}
                        checks.append('sealed_harness_mastery_guard')
                    model_calls.append(surface.session.runtime.calls)
                    command('inspect',output_witness=surface._surface_output_witness.snapshot())
                except BaseException as error:errors.append(error)
                finally:
                    if coordinator and coordinator.owner and not coordinator.owner.closed:
                        try:coordinator.owner.close_verified('supplementary-uat-exit')
                        except BaseException as error:errors.append(error)
            with patch('learning_os.surface.catalog_browser.CatalogBrowserCoordinator',factory):
                for index in range(2):
                    began=time.perf_counter()
                    stop.clear()
                    thread=threading.Thread(target=exercise,args=(index,))
                    thread.start()
                    try:desktop.run(authority,profile,parent=parent)
                    finally:
                        stop.set()
                        thread.join(90)
                    assert not thread.is_alive()
                    if errors:raise ExceptionGroup('sealed_release_uat_failed',errors)
                    records.append({'opening':index+1,'seconds':round(time.perf_counter()-began,3)})
            assert model_calls==[0,1]
            assert historical_integrity()==history
            authority.verify()
        assert not Path(temporary).exists()
        assert forbidden_certification.call_count==0
        report={'scope':'supplementary-real-sealed-release-uat-not-human-acceptance',
            'release_id':authority.release_id,'load_seconds':load_seconds,'openings':records,'checks':checks,
            'model_calls':model_calls,'actual_hermes_https_mock':True,'real_kimi_calls':0,'real_profile_access':False,
            'historical_journals_unchanged':True,'temporary_profile_removed':True,
            'same_release_fingerprints_verified':True,'full_v1_acceptance':False,
            'ordinary_startup_development_certification_calls':forbidden_certification.call_count,
            'seconds':round(time.perf_counter()-started,3)}
        (evidence/'report.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        (evidence/'manifest.json').write_text(json.dumps({'report_sha256':digest(evidence/'report.json'),
            'probe_sha256':digest(Path(__file__))},indent=2)+'\n',encoding='utf-8')
        print('SEALED RELEASE UAT PASSED',flush=True)
    except BaseException as error:
        from learning_os.surface.offline_stages import trace_frames
        (evidence/'failure.json').write_text(json.dumps(trace_frames(error),indent=2)+'\n',encoding='utf-8')
        raise
    finally:
        certification_guard.stop()
        parent.destroy()


if __name__=='__main__':main()

