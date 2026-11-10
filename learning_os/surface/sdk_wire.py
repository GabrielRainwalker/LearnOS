"""Pure installed-SDK serialization in an isolated, network-denied process."""
import json
import socket
import sys
from pathlib import Path


def main():
    dependencies=Path(sys.argv[1]);sys.path.insert(0,str(dependencies))
    def deny(*args,**kwargs):raise PermissionError('serialization_has_no_transport')
    socket.create_connection=deny;socket.getaddrinfo=deny;socket.socket.connect=deny
    from openai import OpenAI,APIStatusError
    import httpx
    request=json.loads(sys.stdin.read())
    captured=[]
    def capture(value):
        captured.append(value.content)
        return httpx.Response(400,json={'error':{'message':'serialization_only','type':'invalid_request_error'}})
    with httpx.Client(transport=httpx.MockTransport(capture)) as transport:
        with OpenAI(api_key='offline-placeholder',base_url='http://127.0.0.1:1/v1',max_retries=0,http_client=transport) as client:
            try:client.chat.completions.create(**request)
            except APIStatusError:pass
    if len(captured)!=1:raise RuntimeError('serialization_failed')
    # Calling the generated endpoint serializer also reproduces SDK key order.
    # Hex is a lossless IPC encoding, not a token estimate.
    print(captured[0].hex())
    return 0


if __name__=='__main__':raise SystemExit(main())
