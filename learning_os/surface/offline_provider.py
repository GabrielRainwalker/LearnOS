"""Controlled local TLS API, synthetic auth, and realistic private K3 responses."""
import copy
import ipaddress
import json
import ssl
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from learning_os.surface.live_transport import SYNTHETIC_KEY, MockTarget
from learning_os.surface.model_gate import UNSAFE
from learning_os.harness.policy import canonical_instruction


class KimiMock:
    def __init__(self, home, *, responses=None, clock=time.time, smoke=False):
        self.home = Path(home)
        self.smoke = smoke
        self.responses = list(responses or [])
        self.clock = clock
        self.calls, self.rejections, self.timestamps = [], [], []
        self.server_names = []
        self.active = 0
        self.max_active = 0
        self.lock = threading.Lock()
        self.started = threading.Event()
        self.stopped = threading.Event()
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'Gate A localhost mock')])
        now = datetime.now(timezone.utc)
        cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
                .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=5))
                .not_valid_after(now + timedelta(days=1))
                .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
                .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1')), x509.DNSName('api.moonshot.ai')]), critical=False)
                .sign(key, hashes.SHA256()))
        self.ca_file = self.home / 'mock-ca.pem'
        self.ca_file.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
        key_file = self.home / 'mock-tls-key.pem'
        key_file.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        mock = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                with mock.lock:
                    mock.active += 1
                    mock.max_active = max(mock.max_active, mock.active)
                try:
                    raw = self.rfile.read(int(self.headers.get('Content-Length', '0')))
                    body = json.loads(raw)
                    with mock.lock:
                        now = mock.clock()
                        if mock.active > 1 or sum(t > now - 60 for t in mock.timestamps) >= 3:
                            mock.rejections.append('tier_zero')
                            return self.reply(429, {'error': {'message': UNSAFE}}, {'Retry-After': '60'})
                        mock.timestamps.append(now)
                        mock.calls.append({'body': body, 'wire': raw, 'authorization_ok': self.headers.get('Authorization') == 'Bearer ' + SYNTHETIC_KEY,
                                           'admission_forwarded': 'X-Learning-OS-Admission' in self.headers,
                                           'path_ok': self.path == '/v1/chat/completions', 'host': self.headers.get('Host')})
                        mock.started.set()
                    if not mock.calls[-1]['authorization_ok']:
                        return self.reply(401, {'error': {'message': UNSAFE}})
                    item = mock.responses.pop(0) if mock.responses else 'valid'
                    if callable(item):
                        item = item(body)
                    if isinstance(item, tuple):
                        return self.reply(*item)
                    reply = mock.valid_response(body)
                    if mock.smoke:
                        reply['usage'].update(completion_tokens=900, total_tokens=1500)
                        reply['usage']['completion_tokens_details']['reasoning_tokens'] = 700
                    if isinstance(item, dict):
                        if mock.stopped.wait(item.get('headers_delay', 0)):
                            return
                        return self.reply(200, reply, delay_body=item.get('body_delay', 0),
                                          partial=item.get('partial'), trickle=item.get('trickle', False))
                    if item == 'length':
                        reply['choices'][0]['finish_reason'] = 'length'
                    elif item == 'incomplete_tool':
                        reply['choices'][0]['message']['tool_calls'][0]['function']['arguments'] = '{'
                    elif item == 'missing_fields':
                        reply['choices'][0]['message']['tool_calls'][0]['function']['arguments'] = '{}'
                    elif item == 'multiple_tools':
                        reply['choices'][0]['message']['tool_calls'] *= 2
                    elif item == 'missing_usage':
                        reply.pop('usage')
                    elif item == 'output_over':
                        reply['usage'].update(completion_tokens=2049, total_tokens=2649)
                    elif item == 'input_over':
                        reply['usage'].update(prompt_tokens=12000, total_tokens=13400)
                    elif item == 'legacy_cache':
                        reply['usage'].pop('prompt_tokens_details')
                        reply['usage']['cached_tokens'] = 100
                        return self.reply(200, reply, {'Msh-Usage-Cache-Write-Tokens-5m': '200'})
                    elif item == 'one_hour_cache':
                        return self.reply(200, reply, {'Msh-Usage-Cache-Write-Tokens-1h': '200'})
                    elif item == 'secret_reflection':
                        reply['choices'][0]['message']['reasoning_content'] = SYNTHETIC_KEY
                    elif item == 'timeout':
                        time.sleep(4)
                    elif item == 'body_timeout':
                        return self.reply(200, reply, delay_body=4)
                    elif item == 'delay':
                        time.sleep(.75)
                    elif item == 'sse':
                        return self.reply(200, 'data: SOURCE_SENTINEL\n\n', {}, 'text/event-stream')
                    elif item == 'bad_json':
                        return self.reply(200, '{', {}, 'application/json')
                    elif item == 'oversized':
                        return self.reply(200, 'X' * 70000, {}, 'application/json')
                    self.reply(200, reply)
                finally:
                    with mock.lock:
                        mock.active -= 1

            def reply(self, status, body, headers=None, content_type='application/json', *, delay_body=0, partial=None, trickle=False):
                data = body.encode() if isinstance(body, str) else json.dumps(body).encode()
                self.send_response(status)
                self.send_header('Content-Type', content_type)
                self.send_header('Content-Length', str(len(data)))
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.end_headers()
                self.wfile.flush()
                try:
                    if partial:
                        self.wfile.write(data[:len(data)//2])
                        self.wfile.flush()
                        if partial == 'close':
                            return
                        data = data[len(data)//2:]
                    if delay_body and mock.stopped.wait(delay_body):
                        return
                    if trickle:
                        for byte in data:
                            self.wfile.write(bytes([byte]))
                            self.wfile.flush()
                            if mock.stopped.wait(.2):
                                return
                        return
                    self.wfile.write(data)
                except OSError:
                    pass
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.set_servername_callback(lambda _socket, server_name, _context: self.server_names.append(server_name))
        tls.load_cert_chain(self.ca_file, key_file)
        self.server.socket = tls.wrap_socket(self.server.socket, server_side=True)
        self.target = MockTarget(f'https://127.0.0.1:{self.server.server_port}/v1', self.ca_file)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @staticmethod
    def valid_response(body):
        public = json.loads(body['messages'][1]['content'])
        action = 'hint' if public['phase'] == 'Diagnose' else 'retry'
        hint = ('H1' if public.get('domain') in ('integer_addition_v1','integer_addition_v2','uniform_motion_v1','python_trace_v1')
                else 'H2') if action == 'hint' else public['hint_level']
        args = {'phase': public['phase'], 'action_kind': action, 'hint_level': hint, 'source_visibility': 'hidden',
                'instruction': canonical_instruction(action, hint), 'diagnosis': 'sem_execucao', 'internal_notes': UNSAFE}
        from learning_os.surface.instruction_selection import is_selection_request
        if is_selection_request(body):
            identity='hint:' + hint if action=='hint' else action
            if 'binding' in public:
                identity=f"{public['domain']}@{public['domain_version']}/{identity}"
            args = {'instruction_id': identity, 'diagnosis': 'sem_execucao'}
        return {'id': 'gate-a-k3', 'created': 0, 'object': 'chat.completion', 'model': 'kimi-k3',
                'choices': [{'index': 0, 'finish_reason': 'tool_calls', 'message': {'role': 'assistant', 'content': UNSAFE,
                 'reasoning_content': UNSAFE, 'tool_calls': [{'id': 'mock-tool', 'type': 'function',
                 'function': {'name': 'learning_os_tutor_turn', 'arguments': json.dumps(args)}}]}}],
                'usage': {'prompt_tokens': 600, 'completion_tokens': 1400, 'total_tokens': 2000,
                          'prompt_tokens_details': {'cached_tokens': 100, 'cache_write_tokens': 200},
                          'completion_tokens_details': {'reasoning_tokens': 1200}}}

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.stopped.set()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
