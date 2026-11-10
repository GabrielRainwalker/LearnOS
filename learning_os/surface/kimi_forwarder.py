"""Credential-owning forwarder: Gate A mock or irreversible Gate B smoke.

Production endpoint and profile are fixed. Raw responses/keys remain private.
"""
import io
import json
import os
import ssl
import sys
import math
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
from urllib.parse import urlsplit
import socket
import re


class ForwarderGuard:
    def __init__(self, home, source, dependencies, project, port):
        self.home = Path(home).resolve()
        self.roots = (self.home, Path(source).resolve(), Path(dependencies).resolve(),
                      Path(project).resolve() / 'learning_os', Path(sys.base_prefix).resolve())
        self.credential = self.home / 'profiles/learning-os/.env'
        self.port = port
        self.events = []

    def deny(self, name):
        self.events.append(name)
        raise PermissionError('gate_a_boundary_denied')

    def audit(self, event, args):
        if event in ('socket.connect', 'socket.connect_ex'):
            if args[1] != ('127.0.0.1', self.port):
                self.deny('network_denied')
        elif event == 'socket.getaddrinfo':
            host = os.fsdecode(args[0]) if isinstance(args[0], bytes) else args[0]
            if host != '127.0.0.1' or int(args[1]) != self.port:
                self.deny('dns_denied')
        elif event in ('socket.sendto', 'subprocess.Popen', 'os.system', 'os.exec', 'os.posix_spawn'):
            self.deny('process_or_udp_denied')
        elif event == 'open' and isinstance(args[0], (str, bytes, os.PathLike)):
            path = Path(os.fsdecode(args[0])).resolve()
            mode, flags = args[1:3]
            writing = isinstance(mode, str) and any(c in mode for c in 'wax+') or isinstance(flags, int) and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC)
            if writing and not path.is_relative_to(self.home):
                self.deny('write_denied')
            if path.name == '.env' or path.name.startswith('.env.') or path.name.lower() in ('auth.json', 'credentials.json') or any(p.lower() in ('profiles', '.hermes') for p in path.parts):
                if path != self.credential or writing:
                    self.deny('profile_or_credential_denied')
            if not any(path.is_relative_to(root) for root in self.roots):
                self.deny('file_denied')


class SmokeGuard(ForwarderGuard):
    def __init__(self, home, source, dependencies, project, payload):
        super().__init__(home, source, dependencies, project, payload.get('mock_port', 443))
        self.mock = payload['mode'] == 'smoke_mock'
        if not self.mock:
            # Lexical path only. Do not touch/resolve the real profile before authority.
            self.credential = Path(source).absolute().parent / 'profiles/learning-os/.env'
        self.credential_enabled = False
        self.journal = Path(payload['journal']).resolve()
        self.journal_paths = {self.journal, Path(str(self.journal) + '-journal'),
                              Path(str(self.journal) + '-wal'), Path(str(self.journal) + '-shm')}
        self.historical = None
        self.historical_paths = set()
        if payload.get('authorization_ordinal') in (2, 3):
            self.historical = Path(payload['historical_journal']).absolute()
            if self.historical.resolve() != self.historical or self.historical == self.journal:
                raise PermissionError('journal_denied')
            self.historical_paths.add(self.historical)
            third = payload['authorization_ordinal'] == 3
            if third:
                second = self.historical.parent / 'second.sqlite3'
                if second.resolve() != second or second == self.journal:
                    raise PermissionError('journal_denied')
                self.historical_paths.add(second)
            if not self.mock:
                from learning_os.surface.projection import PROJECT
                from learning_os.surface.second_authorization import HISTORICAL_SHA
                state = PROJECT / '.learning-os-gate-b'
                from learning_os.surface.third_authorization import SECOND_SHA, history_digest
                if (self.journal != state / ('third.sqlite3' if third else 'second.sqlite3')
                        or self.historical != state / 'surface.sqlite3'
                        or payload['historical_sha'] != (history_digest() if third else HISTORICAL_SHA)
                        or third and (payload.get('first_sha') != HISTORICAL_SHA or payload.get('second_sha') != SECOND_SHA)):
                    raise PermissionError('journal_denied')
        self.addresses = set()
        self.connections = 0
        self.m7 = 'm7_ticket' in payload
        self.m7_anchor = self.journal.parent.with_name(self.journal.parent.name+'.identity.json') if self.m7 else None
        self.m7_reports=set()
        if self.m7:
            from learning_os.surface.m7_accounting import DURABLE_ROOT,test_root
            if self.mock:
                # isolated_env points TEMP at the child scratch. Synthetic
                # accounting lives in a sibling named test root, never a real
                # profile. Admit only siblings of this owned scratch parent.
                if not self.home.name.startswith('learning-os-controlled-forwarder-'):
                    raise PermissionError('journal_denied')
                import tempfile
                tempfile.tempdir=str(self.home.parent)
                test_root(self.journal.parent)
                self.historical_paths={Path(payload['m7_history_root']).absolute()/n for n in ('surface.sqlite3','second.sqlite3','third.sqlite3')}
                for path in self.historical_paths:test_root(path.parent)
            else:
                if self.journal!=DURABLE_ROOT/'accounting.sqlite3':raise PermissionError('journal_denied')
                self.historical_paths={Path(project).absolute()/'.learning-os-gate-b'/n for n in ('surface.sqlite3','second.sqlite3','third.sqlite3')}
                setup=Path(project).absolute()/'docs/setup'
                evidence=json.loads((setup/'learning-os-instruction-selection-evidence.json').read_text())
                if any(Path(n).name!=n for n in evidence['reports']):raise PermissionError('journal_denied')
                self.m7_reports={setup/n for n in evidence['reports']}

    def install_resolver(self):
        original = socket.getaddrinfo
        def resolve(host, port, *args, **kwargs):
            if host not in ('api.moonshot.ai', b'api.moonshot.ai') or port != 443:
                self.deny('dns_denied')
            if self.mock:
                result = [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', ('127.0.0.1', self.port))]
            else:
                result = original(host, port, *args, **kwargs)
            self.addresses.update(row[4] for row in result)
            return result
        socket.getaddrinfo = resolve

    def audit(self, event, args):
        if event in ('socket.connect', 'socket.connect_ex'):
            if args[1] not in self.addresses or self.connections >= 1:
                self.deny('network_denied')
            self.connections += 1
            return
        if event == 'socket.getaddrinfo':
            if args[0] not in ('api.moonshot.ai', b'api.moonshot.ai') or args[1] != 443 or self.mock:
                self.deny('dns_denied')
            return
        if event == 'sqlite3.connect':
            if any(args[0] in (path.as_uri() + '?mode=ro',path.as_uri()+'?mode=ro&immutable=1') for path in self.historical_paths):
                return
            if self.m7 and args[0]==self.journal.as_uri()+'?mode=rw':return
            if Path(args[0]).resolve() != self.journal:
                self.deny('journal_denied')
            return
        if event == 'open' and isinstance(args[0], (str, bytes, os.PathLike)):
            path = Path(os.fsdecode(args[0])).absolute()
            if self.m7:
                if path==self.m7_anchor or (path.parent==self.m7_anchor.parent and path.name.startswith(self.m7_anchor.name+'.pending-')):
                    return
                from learning_os.surface.projection import PROJECT
                if path in self.m7_reports|{PROJECT/'docs/setup/learning-os-financial-risk-v1.json',
                            PROJECT/'docs/setup/learning-os-instruction-selection-evidence.json'}:
                    mode,flags=args[1:3]
                    if isinstance(mode,str) and any(c in mode for c in 'wax+') or isinstance(flags,int) and flags & (os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC):self.deny('historical_write_denied')
                    return
            if path in self.historical_paths:
                mode, flags = args[1:3]
                if (isinstance(mode, str) and any(c in mode for c in 'wax+')
                        or isinstance(flags, int) and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC)):
                    self.deny('historical_write_denied')
                return
            if path == self.credential:
                mode, flags = args[1:3]
                writing = isinstance(mode, str) and any(c in mode for c in 'wax+') or isinstance(flags, int) and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC)
                if not self.credential_enabled or writing or path.resolve() != path:
                    self.deny('profile_or_credential_denied')
                return
            if path.resolve() in self.journal_paths:
                return
        return super().audit(event, args)


def load_smoke_key(path):
    """Only the forwarder calls this, AFTER consuming persisted authority."""
    from learning_os.surface.usage import ForwardingError
    try:
        with path.open('r', encoding='utf-8-sig') as file:
            text = file.read(65537)
        if len(text) > 65536:
            raise ValueError()
        values = []
        for line in text.splitlines():
            match = re.fullmatch(r'\s*(?:export\s+)?KIMI_API_KEY\s*=\s*(.*?)\s*', line)
            if match:
                value = match[1]
                if len(value) >= 2 and value[0] in '\"\'' and value[-1] == value[0]:
                    value = value[1:-1]
                values.append(value)
        if len(values) != 1 or not re.fullmatch(r'[A-Za-z0-9_.-]{12,512}', values[0]):
            raise ValueError()
        return values[0]
    except Exception:
        raise ForwardingError('credential_unavailable') from None


def _offline_trace(timings):
    starts = {}
    events = {'connection.connect_tcp':'connect_seconds', 'connection.start_tls':'tls_seconds',
        'http11.send_request_headers':'write_headers_seconds', 'http11.send_request_body':'write_body_seconds',
        'http11.receive_response_headers':'response_headers_seconds', 'http11.receive_response_body':'response_body_seconds'}
    def trace(event, info):
        # Never inspect, retain or log trace info: it can contain auth headers.
        phase, _, kind = event.rpartition('.')
        if phase not in events: return
        if kind == 'started': starts[phase] = time.perf_counter()
        elif kind in ('complete','failed') and phase in starts:
            key = events[phase]
            timings[key] = timings.get(key, 0.0) + time.perf_counter() - starts.pop(phase)
    return trace


def execute(payload, home, guard=None):
    result = {'code': 'invalid_provider_response', 'stage': 'request_validation', 'dispatch_evidence': 'not_sent'}
    timings = {} if payload.get('mode','offline') == 'offline' else None
    started = time.perf_counter()
    try:
        reply = _execute(payload, home, guard, result, timings)
    except Exception as error:
        # Fixed code/stage only; never reflect exception messages or arguments.
        reply = {**result, 'code': getattr(error, 'code', 'invalid_provider_response')}
    if timings is not None:
        timings['total_seconds'] = time.perf_counter() - started
        reply['timings'] = timings
    return reply


def _mock_billing_options(payload, guard):
    if 'offline_price_time' not in payload: return {}
    from learning_os.surface.usage import ForwardingError
    value = payload['offline_price_time']
    if (payload.get('mode') != 'smoke_mock' or guard is None or getattr(guard,'mock',False) is not True
            or type(value) not in (int,float) or not math.isfinite(value) or value < 0):
        raise ForwardingError('request_not_admitted')
    return {'clock': lambda: value}


def _execute(payload, home, guard, result, timings=None):
    import httpx
    from learning_os.harness.contracts import strict_json
    from learning_os.surface.response_validation import validate_tool_reply
    from learning_os.surface.live_transport import SYNTHETIC_KEY
    from learning_os.surface.usage import cost_usage, ForwardingError
    smoke = payload.get('mode') in ('smoke_real', 'smoke_mock')
    from learning_os.surface.timeout_policy import K3_LOW_TIMEOUTS, offline_caps
    if 'timeout_caps' in payload and payload.get('mode') != 'smoke_mock':
        raise ForwardingError('request_not_admitted')
    timeouts = offline_caps(payload['timeout_caps']) if 'timeout_caps' in payload else K3_LOW_TIMEOUTS
    from learning_os.surface.smoke_authorization import OUTPUT_LIMIT, BODY_LIMIT, billing_preflight, SmokeAuthorization
    limit, output_limit = (BODY_LIMIT, OUTPUT_LIMIT) if smoke else (4096, 2048)
    wire = payload['wire'].encode('utf-8')
    body = strict_json(payload['wire'])
    if (len(wire) > limit or json.dumps(body, sort_keys=True, ensure_ascii=False, allow_nan=False) != json.dumps(payload['expected'], sort_keys=True, ensure_ascii=False, allow_nan=False)
            or body.get('model') != 'kimi-k3' or body.get('reasoning_effort') != 'low'
            or body.get('max_completion_tokens') != output_limit or body.get('stream') is not False
            or body.get('tool_choice') != 'required' or any(k in body for k in ('thinking', 'temperature', 'max_tokens', 'extra_body'))):
        raise ForwardingError('request_not_admitted')
    if smoke:
        if 'm7_ticket' not in payload:billing_preflight(len(wire), acknowledged=True, **_mock_billing_options(payload,guard))
        result['stage'] = 'authority_consume'
        if 'm7_ticket' in payload:
            from learning_os.surface.m7_control import claim_forwarder
            claim_forwarder(payload,mock=guard.mock)
            auth=None
        elif 'authorization_ordinal' in payload:
            if type(payload['authorization_ordinal']) is not int or payload['authorization_ordinal'] not in (2, 3):
                raise ForwardingError('authorization_missing')
            from learning_os.surface.second_authorization import SecondAuthorization
            if payload['authorization_ordinal'] == 3:
                from learning_os.surface.third_authorization import ThirdAuthorization
                auth = ThirdAuthorization(payload['journal'], payload['historical_journal'], payload['historical_sha'],
                                          payload['certified_fingerprints'], payload['grant_id'],
                                          first_sha=payload['first_sha'], second_sha=payload['second_sha'])
            else:
                auth = SecondAuthorization(payload['journal'], payload['historical_journal'], payload['historical_sha'],
                                           payload['certified_fingerprints'], payload['grant_id'])
        else:
            auth = SmokeAuthorization(payload['journal'])
        try:
            if auth is not None:auth.consume(body, wire, payload['reservation'])
        finally:
            if auth is not None:auth.close()
        guard.credential_enabled = True
        result['stage'] = 'credential_load'
        key = load_smoke_key(guard.credential)
        if key in payload['wire']:
            raise ForwardingError('request_not_admitted')
        result['stage'] = 'tls_setup'
        tls = ssl.create_default_context(cafile=str(home / 'mock-ca.pem')) if guard.mock else ssl.create_default_context()
        guard.install_resolver()
    else:
        credential = home / 'profiles/learning-os/.env'
        text = credential.read_text(encoding='utf-8')
        if text != 'KIMI_API_KEY=' + SYNTHETIC_KEY + '\n' or SYNTHETIC_KEY in payload['wire']:
            raise ForwardingError('mock_only_boundary')
        key = text.split('=', 1)[1].strip()
        tls = ssl.create_default_context(cafile=str(home / 'mock-ca.pem'))
    result['stage'] = 'transport_setup'
    transport = httpx.HTTPTransport(verify=tls, retries=0, trust_env=False, limits=httpx.Limits(max_connections=1, max_keepalive_connections=0))
    try:
        timeout = httpx.Timeout(connect=timeouts.connect, write=timeouts.write, read=timeouts.headers, pool=timeouts.pool) if smoke else httpx.Timeout(3)
        with httpx.Client(transport=transport, trust_env=False, follow_redirects=False, timeout=timeout) as client:
            result.update(stage='http_exchange', dispatch_evidence='indeterminate')
            with client.stream('POST', payload['endpoint'], content=wire,
                               headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json', 'Accept': 'application/json'},
                               **({'extensions': {'trace': _offline_trace(timings)}} if timings is not None else {})) as response:
                result['wire_bytes'] = len(wire)
                result['http_status'] = response.status_code
                result.update(stage='response_headers', dispatch_evidence='response_received')
                if smoke:
                    # Verified pinned HTTPX/httpcore timeout extension: body
                    # reads begin only during iter_bytes(), after header return.
                    response.request.extensions['timeout']['read'] = timeouts.body
                if response.status_code == 429:
                    header = response.headers.get('Retry-After', '60')
                    try:
                        delay = int(header)
                        if delay < 0:
                            delay = 60
                    except ValueError:
                        try:
                            delay = math.ceil((parsedate_to_datetime(header) - datetime.now(timezone.utc)).total_seconds())
                        except (ValueError, TypeError, OverflowError):
                            delay = 60
                    return {**result, 'code': 'rate_limited', 'retry_after': max(0, min(delay, 86400))}
                if response.status_code != 200:
                    return {**result, 'code': 'provider_unavailable'}
                # Only the approved default 5m tariff is priced by this milestone.
                # Unknown/mismatched TTL billing cannot silently use the cheaper rate.
                try:
                    one_hour_writes = int(response.headers.get('Msh-Usage-Cache-Write-Tokens-1h', '0'))
                    five_minute_header = response.headers.get('Msh-Usage-Cache-Write-Tokens-5m')
                    five_minute_writes = int(five_minute_header) if five_minute_header is not None else None
                    if one_hour_writes != 0 or five_minute_writes is not None and five_minute_writes < 0:
                        return {**result, 'code': 'usage_unknown'}
                except ValueError:
                    return {**result, 'code': 'usage_unknown'}
                if response.headers.get('Content-Type', '').split(';')[0].strip() != 'application/json':
                    return result
                result['stage'] = 'response_body'
                chunks, size = [], 0
                for chunk in response.iter_bytes():
                    size += len(chunk)
                    if size > 65536:
                        return result
                    chunks.append(chunk)
                validation_started = time.perf_counter()
                result['stage'] = 'response_validation'
                result['validation_failure'] = 'response_json'
                raw = b''.join(chunks).decode('utf-8')
                reply = strict_json(raw)
                if not isinstance(reply, dict):
                    result['validation_failure'] = 'response_envelope'
                    return result
                # Never pass a reflected credential into Hermes/native transcripts.
                if key in json.dumps(reply, ensure_ascii=False):
                    result['validation_failure'] = 'credential_reflection'
                    return result
                result['validation_failure'] = 'usage_contract'
                usage = reply.get('usage')
                if five_minute_writes is not None and isinstance(usage, dict):
                    details = usage.setdefault('prompt_tokens_details', {})
                    if not isinstance(details, dict) or 'cache_write_tokens' in details and details['cache_write_tokens'] != five_minute_writes:
                        return {**result, 'code': 'usage_unknown'}
                    details['cache_write_tokens'] = five_minute_writes
                record = cost_usage(usage)
                safe_usage = {'prompt_tokens': record['input_tokens'], 'completion_tokens': record['output_tokens']}
                if 'cached_tokens' in usage:
                    safe_usage['cached_tokens'] = record['cached_tokens']
                if record['cache_breakdown_known']:
                    safe_usage['prompt_tokens_details'] = {'cached_tokens': record['cached_tokens'], 'cache_write_tokens': record['cache_write_tokens']}
                if record['reasoning_tokens'] is not None:
                    safe_usage['completion_tokens_details'] = {'reasoning_tokens': record['reasoning_tokens']}
                result['usage'] = safe_usage
                turn = validate_tool_reply(reply, result, smoke=smoke, output_limit=output_limit,
                                           output_tokens=record['output_tokens'], request=body)
                if timings is not None: timings['response_validation_seconds'] = time.perf_counter() - validation_started
                if turn is None:
                    return result  # retain validated numeric usage even when no tool is delivered
                if smoke:
                    # A raw-key scan alone cannot catch encoded reflection. No
                    # provider free text, identifiers, notes or reasoning cross
                    # the credential-owning child boundary. Harness alone still
                    # authorizes transitions after receiving this canonical DTO.
                    from learning_os.surface.instruction_selection import selection
                    safe_turn = selection(turn,request=body)
                    reply = {'id': 'learning-os-smoke', 'object': 'chat.completion', 'created': 0,
                             'model': 'kimi-k3', 'usage': safe_usage,
                             'choices': [{'index': 0, 'finish_reason': 'tool_calls',
                                          'message': {'role': 'assistant', 'content': None,
                                                      'tool_calls': [{'id': 'learning-os-smoke-tool', 'type': 'function',
                                                                      'function': {'name': 'learning_os_tutor_turn',
                                                                                   'arguments': json.dumps(safe_turn)}}]}}]}
                result.update(code='ok', response=reply)
                return result
    except httpx.TimeoutException as error:
        from learning_os.surface.smoke_diagnostics import timeout_result
        kind = next((name for name, cls in (('connect', httpx.ConnectTimeout), ('read', httpx.ReadTimeout),
                                           ('write', httpx.WriteTimeout), ('pool', httpx.PoolTimeout))
                     if isinstance(error, cls)), 'other')
        return timeout_result(result, kind)


def main():
    source, dependencies, project, home = map(Path, sys.argv[1:5])
    payload = json.loads(sys.stdin.read())
    guard = None
    result = {'code': 'mock_only_boundary'}
    with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
        try:
            endpoint = urlsplit(payload['endpoint'])
            smoke = payload.get('mode') in ('smoke_real', 'smoke_mock')
            if 'offline_price_time' in payload and payload.get('mode') != 'smoke_mock':
                raise PermissionError('mock_only')
            if smoke:
                from_path = str(project)
                sys.path.insert(0, from_path)
                from learning_os.surface.smoke_authorization import ENDPOINT
                if payload['endpoint'] != ENDPOINT or Path(payload['home']).resolve() != home.resolve() or (payload['mode'] == 'smoke_real' and 'mock_port' in payload):
                    raise PermissionError('endpoint_denied')
            elif payload.get('mode', 'offline') != 'offline' or (Path(payload['home']).resolve() != home.resolve() or endpoint.scheme != 'https'
                    or endpoint.hostname != '127.0.0.1' or endpoint.port != payload['port']
                    or endpoint.path != '/v1/chat/completions' or endpoint.username or endpoint.password
                    or endpoint.query or endpoint.fragment):
                raise PermissionError('mock_only')
            if any(any(word in name.upper() for word in ('API_KEY', 'TOKEN', 'SECRET', 'PASSWORD')) for name in os.environ):
                raise PermissionError('credential_environment')
            guard = SmokeGuard(home, source, dependencies, project, payload) if smoke else ForwarderGuard(home, source, dependencies, project, endpoint.port)
            sys.addaudithook(guard.audit)
            sys.path[:0] = [str(project), str(source), str(dependencies)]
            result = execute(payload, home, guard)
        except Exception as error:
            # Preserve validated usage from a malformed complete tool response.
            result = {'code': getattr(error, 'code', 'invalid_provider_response')}
    result['guard_events'] = guard.events if guard else ['startup_denied']
    print(json.dumps(result))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
