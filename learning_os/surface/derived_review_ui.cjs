// Private exact review of a rule-generated question; no answer/reveal route.
(()=>{
 const fragment=location.hash.slice(1);if(fragment)sessionStorage.setItem('learning-os-session',fragment);
 history.replaceState(null,'','/');const capability=sessionStorage.getItem('learning-os-session')||'';
 const headers=()=>({'Content-Type':'application/json','X-Learning-OS-Session':capability});
 document.body.replaceChildren();const root=document.body;
 const add=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;root.append(e);return e;};
 add('h1','Revisar prática gerada');const status=add('p','Carregando.');status.id='status';
 let state,busy=false;const question=add('pre');question.id='derived-question';
 const original=add('pre');original.id='derived-reference';const metadata=add('pre');metadata.id='derived-metadata';
 const approve=add('button','Aprovar exatamente esta prática nova');approve.id='derived-approve';approve.disabled=true;
 approve.onclick=async()=>{
  if(busy||!state)return;busy=true;approve.disabled=true;
  try{
   const response=await fetch('/api/catalog/approve',{method:'POST',headers:{...headers(),'X-Learning-OS-Request':state.request_id},
    body:JSON.stringify({package_hash:state.package_hash,reference_reviewed:true,generated_parameters_reviewed:true})});
   if(!response.ok)throw Error('refused');const value=await response.json();if(value.status!=='review_closed')throw Error('refused');
   question.textContent='';original.textContent='';status.textContent='Revisão aprovada. Fechando o contexto privado.';
  }catch{status.textContent='Revisão recusada. Nenhuma tentativa foi iniciada.';busy=false;approve.disabled=false;}
 };
 fetch('/api/session/progress',{headers:headers(),cache:'no-store'}).then(async r=>{
  if(!r.ok)throw Error('unavailable');state=await r.json();question.textContent='Enunciado gerado por regra (não é o original)\n'+state.derived_statement;
  original.textContent='Exercício de referência — original verbatim\n'+state.original+'\nTradução do original\n'+state.translation;
  metadata.textContent='Parâmetros e retenção revisados\n'+JSON.stringify(state.domain,null,2)+'\nPacote '+state.package_hash+'\nReferência '+state.reference_package+'\nGerador '+state.generator_sha256;
  status.textContent=state.warning;approve.disabled=false;document.documentElement.dataset.sessionReady='true';
 }).catch(()=>status.textContent='Prática indisponível. Nenhuma aprovação ou tentativa foi iniciada.');
})();
