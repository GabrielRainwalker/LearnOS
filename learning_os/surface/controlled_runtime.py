"""H1-only controlled operation over the existing Hermes/gate/HTTPX path.

Offline construction requires a loopback HTTPS target. Real construction needs
an attended local enablement capability plus the distinct persisted approvals.
Neither a browser DTO nor a certification JSON can manufacture that capability.
"""
import hashlib
import json
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path
from learning_os.harness.diagnostic_scope import DiagnosticScope,H1
from learning_os.surface.live_transport import InstalledRuntime,MockTarget,installed_sanitizer,k3_request,SYNTHETIC_KEY
from learning_os.surface.session import isolated_env
from learning_os.surface.model_gate import RequestGate
from learning_os.surface.m7_control import ControlledCall
from learning_os.surface.m7_pricing import FinanceError,ENDPOINT
from learning_os.surface.projection import PROJECT
from learning_os.surface.usage import ForwardingError
from learning_os.surface.process_tree import owned_run
from learning_os.surface.timeout_policy import K3_LOW_TIMEOUTS


class _LivePermit:
    def __init__(self):raise FinanceError('attended_enablement_required')

    @classmethod
    def attended(cls,certificate,current,pricing,read_confirmation=input):
        # The certificate is an in-memory result of fresh execution, not a
        # deserialized report. Its verifier additionally checks the immutable run.
        from learning_os.surface.controlled_certification import _ControlledCertificate
        if type(certificate) is not _ControlledCertificate:raise FinanceError('real_authorization_unavailable')
        import time
        from urllib.parse import urlsplit
        pricing.validate(time.time())
        if any(urlsplit(url).scheme!='https' or urlsplit(url).hostname!='platform.kimi.ai'
               or not urlsplit(url).path.startswith('/docs/') for url in pricing.data['source_snapshots']):
            raise FinanceError('pricing_incomplete')
        certificate.verify(current())
        phrase='ENABLE CONTROLLED REAL TRANSPORT '+certificate.application
        if read_confirmation(phrase+'\n> ')!=phrase:raise FinanceError('real_authorization_unavailable')
        obj=object.__new__(cls);obj.certificate=certificate;obj.current=current;obj.pricing=pricing.identity
        obj.verify();return obj

    def verify(self):self.certificate.verify(self.current())


class ControlledRuntime(InstalledRuntime):
    mode='controlled_pending_authorization'
    def __init__(self,source,python,dependencies,store,pricing,fingerprints,*,mock=None,permit=None,timeout_caps=None):
        if store.offline:
            if type(mock) is not MockTarget or permit is not None:raise FinanceError('synthetic_only')
        elif type(permit) is not _LivePermit or mock is not None:raise FinanceError('real_authorization_unavailable')
        else:
            permit.verify()
            if permit.pricing!=pricing.identity:raise FinanceError('pricing_snapshot_mismatch')
        if timeout_caps is not None and not store.offline:raise FinanceError('synthetic_only')
        from learning_os.surface.timeout_policy import offline_caps
        self.timeouts=offline_caps(timeout_caps) if timeout_caps else K3_LOW_TIMEOUTS
        self.timeout_caps=timeout_caps
        super().__init__(source,python,dependencies)
        self.financial_lock=threading.RLock()
        self.store,self.pricing,self.current_fingerprints=store,pricing,fingerprints
        self.target,self.permit=mock,permit;self.call=None;self.scope=None;self.active=False;self.spent=False
        self.sanitizer=installed_sanitizer(source);self.last_forwarder={};self.worker_timeout=self.timeouts.worker

    def invoke_worker(self,*args,**kwargs):return owned_run(*args,**kwargs)
    def close(self):
        if hasattr(self,'ordinary'):self.ordinary.close()
        with self.financial_lock,self.store.lock:self.store.close()

    def project_request(self,request):
        if json.loads(request['messages'][1]['content']).get('domain')=='integer_addition_v1':
            return self._ordinary().project_request(request)
        # Session hooks issue the trusted scope before projection.
        if self.scope is None:raise ForwardingError('request_not_admitted')
        value=k3_request(self.scope.project(request),self.sanitizer)
        value['max_completion_tokens']=1024
        return value

    def serialize(self,request):
        with tempfile.TemporaryDirectory(prefix='learning-os-serializer-') as home:
            done=owned_run([str(self.python),'-I','-S','-B','-X','utf8',str(PROJECT/'learning_os/surface/sdk_wire.py'),str(self.dependencies)],
                input=json.dumps(request),capture_output=True,text=True,encoding='utf-8',cwd=home,env=isolated_env(home),timeout=45)
            try:
                if done.returncode:raise ValueError()
                wire=bytes.fromhex(done.stdout.strip())
                if not 0<len(wire)<=2560 or json.loads(wire)!=request:raise ValueError()
                return wire
            except (ValueError,TypeError):raise ForwardingError('request_not_admitted') from None

    def prepare(self,harness,session_id,operation_id,request):
        from learning_os.surface.m7_authorization import build_proposal_binding
        self.scope.check(harness,session_id,operation_id,request)
        wire=self.serialize(request)
        binding=build_proposal_binding(harness,session_id,operation_id,request,wire,H1,self.pricing,
            self.current_fingerprints(),self.store.clock(),scope=self.scope)
        old=self.store.db.execute('SELECT binding FROM m7_proposals WHERE request_id=?',(operation_id,)).fetchone()
        if old:binding['expires_at']=json.loads(old[0])['expires_at']
        proposal=self.store.propose(binding,self.pricing)
        self.call=ControlledCall(self.store,proposal['ticket'],harness,self.scope,request,wire,self.pricing,self.current_fingerprints)
        if self.permit:self.call.enable_real(self.permit)
        return proposal

    def run(self,database,session_id,request_id,request):
        if json.loads(request['messages'][1]['content']).get('domain')=='integer_addition_v1':
            return self._ordinary().run(database,session_id,request_id,request)
        # Ordinary browser submission only creates a proposal; no model call.
        if not self.active:
            raise ForwardingError('authorization_missing')
        return super().run(database,session_id,request_id,request)

    def _ordinary(self):
        if self.target is None:raise ForwardingError('mock_only_boundary')
        if not hasattr(self,'ordinary_journal'):raise ForwardingError('request_not_admitted')
        if not hasattr(self,'ordinary'):
            from learning_os.surface.live_transport import OwnedMockForwardingRuntime
            self.ordinary=OwnedMockForwardingRuntime(self.source,self.python,self.dependencies,self.target,self.ordinary_journal)
        return self.ordinary

    def worker_options(self):
        return {'mode':'kimi_smoke','stream':False,'diagnostic_scope':self.scope.data(),
            **({'timeout_caps':self.timeout_caps} if self.timeout_caps else {})}

    def execute_approved(self,database):
        if self.permit:self.permit.verify()
        if self.call is None or self.active or self.spent:raise FinanceError('ticket_spent_expired_or_mismatched')
        c=self.call;c._approved();c.scope.check(c.harness,c.scope.session_id,c.scope.operation_id,c.request)
        self.active=True;self.spent=True
        try:return self.run(database,c.scope.session_id,c.scope.operation_id,c.request)
        finally:self.active=False

    def gate(self,request,session_id,request_id):
        if not self.active or not self.call or request!=self.call.request:raise ForwardingError('request_not_admitted')
        return RequestGate(request,budget=1,forwarding=lambda body,wire:self.forward(body,wire))

    def forward(self,body,wire):
        c=self.call
        if not self.active or wire!=c.wire or body!=c.request:raise ForwardingError('request_not_admitted')
        # Validation, reservation and consumption precede process creation/key.
        c.reserve();c.consume();reservation=c.store.status(c.ticket)['reservation']
        try:
            with tempfile.TemporaryDirectory(prefix='learning-os-controlled-forwarder-') as scratch:
                home=Path(scratch);offline=c.store.offline
                payload={'wire':wire.decode(),'expected':body,'home':scratch,'endpoint':ENDPOINT,
                    'mode':'smoke_mock' if offline else 'smoke_real','journal':str(c.store.path),
                    'reservation':reservation,'m7_ticket':c.ticket,'m7_fingerprints':self.current_fingerprints()}
                if offline:
                    key=home/'profiles/learning-os/.env';key.parent.mkdir(parents=True)
                    key.write_text('KIMI_API_KEY='+SYNTHETIC_KEY+'\n',encoding='utf-8')
                    shutil.copyfile(self.target.ca_file,home/'mock-ca.pem')
                    payload.update(mock_port=self.target.port,m7_history_root=str(c.store.history.paths[0].parent),
                        m7_history_review=c.store.history.review,offline_price_time=c.store.clock())
                    if self.timeout_caps:payload['timeout_caps']=self.timeout_caps
                done=owned_run([str(self.python),'-I','-S','-B','-X','utf8',str(PROJECT/'learning_os/surface/kimi_forwarder.py'),
                    str(self.source),str(self.dependencies),str(PROJECT),scratch],input=json.dumps(payload),
                    capture_output=True,text=True,encoding='utf-8',cwd=scratch,env=isolated_env(scratch),timeout=self.timeouts.forwarder)
                try:value=json.loads(done.stdout)
                except (ValueError,TypeError):value={}
                self._reload_store()
                from learning_os.surface.smoke_diagnostics import safe_forwarder_diagnostics
                self.last_forwarder=safe_forwarder_diagnostics(value)
                if value.get('usage'):c.store.report_usage(c.ticket,value['usage'],c.pricing)
                else:c.store.uncertain(c.ticket,'provider_timeout' if value.get('code')=='provider_timeout' else 'provider_unavailable')
                if value.get('code')=='rate_limited':
                    # Existing persistent cooldown table; never retry.
                    with c.store.lock:
                        c.store.db.execute("INSERT INTO kimi_control VALUES('cooldown',?) ON CONFLICT(name) DO UPDATE SET value=MAX(value,excluded.value)",
                            (c.store.clock()+max(60,min(value.get('retry_after',60),86400)),))
                        c.store._checkpoint()
                if done.returncode or value.get('guard_events') or value.get('code')!='ok':
                    raise ForwardingError(value.get('code','provider_unavailable'))
                return value['response']
        except BaseException as error:
            self._reload_store()
            if c.store.status(c.ticket)['status'] in ('consumed_offline','reserved_offline'):
                c.store.uncertain(c.ticket,'provider_timeout' if isinstance(error,subprocess.TimeoutExpired) else 'provider_unavailable')
            if isinstance(error,ForwardingError):raise
            raise ForwardingError('provider_timeout' if isinstance(error,subprocess.TimeoutExpired) else 'provider_unavailable') from None

    def _reload_store(self):
        from learning_os.surface.m7_accounting import Milestone7Accounting
        with self.financial_lock:
            old=self.call.store
            with old.lock:old.close()
            # Only the current owned child may advance the external anchor.
            # Startup uses ordinary recovery, never this continuation.
            new=Milestone7Accounting._open(old.root,old.history,old.clock,old.offline,recover=False)
            self.call.store=self.store=new
