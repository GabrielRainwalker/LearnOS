"""Fixed operator metadata only: never exception text, secrets or model content."""
from learning_os.surface.usage import REASONS
from learning_os.surface.response_validation import FINISH_REASONS, VALIDATION_FAILURES

STAGES = frozenset({'request_validation', 'authority_consume', 'credential_load',
                    'tls_setup', 'transport_setup', 'http_exchange', 'response_headers',
                    'response_body', 'response_validation', 'forwarder_process_timeout',
                    'forwarder_process_failed', 'worker_process_timeout', 'connect_wait',
                    'request_write', 'pool_wait', 'response_header_wait'})
TIMEOUT_KINDS = frozenset({'connect', 'read', 'write', 'pool', 'other', 'process'})
DISPATCH_EVIDENCE = frozenset({'not_sent', 'indeterminate', 'response_received'})
GUARD_EVENTS = frozenset({'network_denied', 'dns_denied', 'journal_denied',
                          'profile_or_credential_denied', 'write_denied', 'file_denied',
                          'process_or_udp_denied', 'startup_denied'})


def safe_forwarder_diagnostics(value):
    if not isinstance(value, dict):
        return {}
    result = {}
    for key, allowed in (('code', REASONS | {'ok'}), ('stage', STAGES),
                         ('timeout_kind', TIMEOUT_KINDS), ('dispatch_evidence', DISPATCH_EVIDENCE),
                         ('finish_reason', FINISH_REASONS), ('validation_failure', VALIDATION_FAILURES)):
        if isinstance(value.get(key), str) and value[key] in allowed:
            result[key] = value[key]
    for key, low, high in (('http_status', 100, 599), ('wire_bytes', 1, 4096), ('process_exit_code', -2147483648, 4294967295),
                           ('tool_call_count', 0, 9)):
        number = value.get(key)
        if type(number) is int and low <= number <= high:
            result[key] = number
    for key in ('tool_calls_present', 'expected_tool_name_matched', 'arguments_valid', 'assistant_content_present'):
        if type(value.get(key)) is bool:
            result[key] = value[key]
    events = value.get('guard_events')
    if isinstance(events, list):
        result['guard_events'] = sorted({event for event in events if isinstance(event, str) and event in GUARD_EVENTS})
    return result


def timeout_result(result, kind):
    kind = kind if kind in TIMEOUT_KINDS else 'other'
    # A read/write timeout can occur after partial or complete transmission.
    # A null status proves neither successful dispatch nor absence of dispatch.
    evidence = ('response_received' if type(result.get('http_status')) is int
                else 'not_sent' if kind in {'connect', 'pool'} else 'indeterminate')
    stage = {'connect': 'connect_wait', 'write': 'request_write', 'pool': 'pool_wait'}.get(kind)
    if kind == 'read':
        stage = 'response_body' if type(result.get('http_status')) is int else 'response_header_wait'
    return {**result, **({'stage': stage} if stage else {}), 'code': 'provider_timeout', 'timeout_kind': kind,
            'dispatch_evidence': evidence}


def smoke_failure_details(receipt, forwarder):
    reason = receipt.get('reason')
    return {'failure_reason': reason if isinstance(reason, str) and reason in REASONS else None,
            'forwarder': safe_forwarder_diagnostics(forwarder)}
