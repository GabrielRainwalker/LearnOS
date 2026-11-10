// Private owned source selector. No file upload, model request or approval.
(()=>{
 const fragment=location.hash.slice(1);if(fragment)sessionStorage.setItem('learning-os-session',fragment);
 history.replaceState(null,'','/');const capability=sessionStorage.getItem('learning-os-session')||'';
 const headers=()=>({'Content-Type':'application/json','X-Learning-OS-Session':capability});
 const root=document.body;root.replaceChildren();
 const add=(tag,text,id)=>{const n=document.createElement(tag);if(text)n.textContent=text;if(id)n.id=id;root.append(n);return n;};
 add('h1','Biblioteca · selecionar trechos de uma página');
 const warning=add('p','');const locator=add('p','');const status=add('p','Carregando.','status');
 add('p','Selecione somente o enunciado; separe a leitura e a resolução. A aprovação será feita em outra janela privada. Nenhuma tentativa é criada aqui.');
 const original=add('textarea','','intake-original');original.readOnly=true;original.rows=16;original.style.width='100%';
 let state,busy=false;const spans={statement:null,reading:[],solutions:[]};
 const ranges=add('pre','','intake-ranges');
 const buttons=[];
 for(const [role,label] of [['statement','Usar seleção como enunciado'],['reading','Usar seleção como leitura'],['solutions','Usar seleção como resolução privada']]){
  const b=add('button',label,'span-'+role);buttons.push(b);b.onclick=()=>{
   if(!state||busy||original.value!==state.text)return;
   const start=Array.from(original.value.slice(0,original.selectionStart)).length;
   const end=Array.from(original.value.slice(0,original.selectionEnd)).length;
   if(start>=end){status.textContent='Selecione um trecho do original.';return;}
   spans[role]=role==='statement'?[start,end]:[[start,end]];ranges.textContent=JSON.stringify(spans,null,2);
  };
 }
 function field(label,id,tag='input'){add('label',label).htmlFor=id;return add(tag,'',id);}
 const logical=field('Identidade lógica do exercício (letras minúsculas, números e hífen)','intake-logical');
 const domain=field('Atividade suportada','intake-domain','select');
 for(const [v,label] of [['integer_addition_v2','Adição inteira exata'],['uniform_motion_v1','Movimento uniforme (metros/segundos)'],['python_trace_v1','Previsão de traçado fixo Python — sem execução']]){
  const o=document.createElement('option');o.value=v;o.textContent=label;domain.append(o);
 }
 const parameters=field('Parâmetros: adição = parcelas separadas por vírgula; movimento = velocidade,tempo; traçado = início,incrementos','intake-parameters');
 const retention=field('Objetivo aprovado','intake-retention','select');
 for(const [v,t] of [['consultar','Consultar — produção fechada'],['fluente','Fluência — exige também evidências ainda indisponíveis'],['descartar','Descartar']]){
  const o=document.createElement('option');o.value=v;o.textContent=t;retention.append(o);
 }
 const translation=field('Tradução pt-BR separada do original','intake-translation','textarea');translation.rows=5;
 const printed=field('Página impressa confirmada (opcional; não inferida do PDF)','intake-printed');
 const version=field('Versão do exercício','intake-version');version.value='1';
 const tv=field('Versão da tradução','intake-translation-version');tv.value='1';
 const prepare=add('button','Preparar versão pendente para revisão','intake-prepare');buttons.push(prepare);
 prepare.onclick=async()=>{
  if(!state||busy||!spans.statement)return;busy=true;for(const b of buttons)b.disabled=true;
  try{
   const numbers=parameters.value.split(',').map(s=>{if(!/^(0|[1-9][0-9]{0,5})$/.test(s.trim()))throw Error('invalid');return Number(s.trim());});
   let params;if(domain.value==='integer_addition_v2')params={operands:numbers};
   else if(domain.value==='uniform_motion_v1'){if(numbers.length!==2)throw Error('invalid');params={speed_m_s:numbers[0],duration_s:numbers[1]};}
   else params={start:numbers[0],increments:numbers.slice(1)};
   if(!/^[1-9][0-9]{0,5}$/.test(version.value)||!/^[1-9][0-9]{0,5}$/.test(tv.value))throw Error('invalid');
   const body={page:state.page,spans,domain_spec:{domain_id:domain.value,version:domain.value==='integer_addition_v2'?2:1,logical_id:logical.value,retention:retention.value,parameters:params},
    translation:translation.value,printed_page:printed.value||null,version:Number(version.value),translation_version:Number(tv.value)};
   const r=await fetch('/api/catalog/prepare',{method:'POST',headers:{...headers(),'X-Learning-OS-Request':state.request_id},body:JSON.stringify(body)});
   if(!r.ok)throw Error('refused');const receipt=await r.json();if(receipt.status!=='selection_closed')throw Error('refused');
   original.value='';translation.value='';status.textContent='Versão pendente preparada. Fechando este contexto antes da revisão.';
   return;
  }catch{status.textContent='Seleção recusada. Confira trechos, parâmetros, versões e tradução. Não houve aprovação nem tentativa.';}
  busy=false;for(const b of buttons)b.disabled=false;
 };
 for(const b of buttons)b.disabled=true;
 fetch('/api/session/progress',{headers:headers(),cache:'no-store'}).then(async r=>{
  if(!r.ok)throw Error('unavailable');state=await r.json();original.value=state.text;
  if(original.value!==state.text)throw Error('text_changed');
  warning.textContent=state.warning;locator.textContent=`SHA-256 ${state.page.source_hash} · PDF ${state.page.pdf_page} · texto ${state.page.page_hash}`;
  status.textContent='Selecione trechos do original. Exposição conservadora registrada.';
  for(const b of buttons)b.disabled=false;document.documentElement.dataset.sessionReady='true';
 }).catch(()=>{state=null;original.value='';status.textContent='Página indisponível. Nenhuma aprovação ou tentativa foi iniciada.';});
 addEventListener('pagehide',()=>{original.value='';translation.value='';});
})();
