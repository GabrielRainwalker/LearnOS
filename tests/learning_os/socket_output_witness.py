"""Passive test witness of all exact learner-response socket writes.

No routing, buffering-for-delivery, synthetic response or extra HTTP request.
Capture attempted writes conservatively, including bodies Chrome later aborts.
The witness remains in test memory, never a browser API or persisted log.
"""
import threading
import hashlib


class SocketOutputWitness:
    def __init__(self,surface):
        self.rows=[];self.lock=threading.RLock();self.surface=surface
        handler=surface.server.RequestHandlerClass
        original_setup,original_finish=handler.setup,handler.finish;witness=self
        class Tee:
            def __init__(self,stream,row,request):self.stream,self.row,self.request=stream,row,request
            def __getattr__(self,name):return getattr(self.stream,name)
            def write(self,data):
                with witness.lock:
                    owner=getattr(self.request,'headers',{}).get('X-Learning-OS-Owned-View','')
                    self.row['owner_hash']=hashlib.sha256(owner.encode()).hexdigest()
                    self.row['bytes'].append(bytes(data))
                return self.stream.write(data)
        def setup(request):
            original_setup(request)
            row={'bytes':[],'complete':False,'owner_hash':None}
            with witness.lock:witness.rows.append(row)
            request._learning_os_output_row=row
            request.wfile=Tee(request.wfile,row,request)
        def finish(request):
            try:return original_finish(request)
            finally:
                with witness.lock:request._learning_os_output_row['complete']=True
        handler.setup,handler.finish=setup,finish

    def snapshot(self):
        with self.lock:
            identity=hashlib.sha256(self.surface.owner_token.encode()).hexdigest()
            rows=[r for r in self.rows if r['owner_hash']==identity]
            return {'responses':len(rows),'complete':all(r['complete'] for r in rows),
                    'text':b''.join(b''.join(r['bytes']) for r in rows).decode('utf-8')}


def attach(surface):
    surface._surface_output_witness=SocketOutputWitness(surface)
