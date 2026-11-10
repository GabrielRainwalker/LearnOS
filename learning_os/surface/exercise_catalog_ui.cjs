// Trusted public metadata only. Switching always destroys the entire context.
(()=>{
 const el=id=>document.getElementById(id),fragment=location.hash.slice(1);
 if(fragment)sessionStorage.setItem('learning-os-session',fragment);
 history.replaceState(null,'','/');const capability=sessionStorage.getItem('learning-os-session')||'';
 const headers=()=>({'Content-Type':'application/json','X-Learning-OS-Session':capability});
 let catalog=null,pending=false,target=null,targetEntry='reading';
 const workspace=document.documentElement.dataset.workspace==='true';
 const filter=document.createElement('select');filter.id='catalog-filter';filter.setAttribute('aria-label','Filtrar por assunto');
 for(const [value,label] of [['','Todos os assuntos'],['Matemática','Matemática'],['Física','Física'],...(workspace?[['Programação','Programação']]:[])]){
  const option=document.createElement('option');option.value=value;option.textContent=label;filter.append(option);
 }
 el('exercise-cards').before(filter);
 filter.onchange=()=>{for(const article of document.querySelectorAll('[data-exercise]'))article.hidden=!!filter.value&&article.dataset.subject!==filter.value;};
 const note=value=>el('navigation-status').textContent=value;
 const local=()=>window.learningOSNavigation;
 async function call(url,options={}){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
  try{const r=await fetch(url,{headers:headers(),cache:'no-store',...options,signal:controller.signal});
   if(!r.ok)throw Error('unavailable');return await r.json();}finally{clearTimeout(timer);}
 }
 function controls(){for(const button of document.querySelectorAll('#catalog-panel button'))button.disabled=!catalog||pending||(workspace&&document.documentElement.dataset.workspaceReady!=='true')||!!local()?.pending()||!!local()?.authorizing?.();}
 async function refresh(){
  catalog=await call('/api/catalog');const cards=el('exercise-cards');cards.replaceChildren();
  for(const item of catalog.exercises){
   const article=document.createElement('article');article.dataset.exercise=item.logical_id;article.dataset.subject=item.subject;
   const source=({reviewed_pdf:'Livro · enunciado revisado',reviewed_exercise:'Fonte local · exercício revisado',regression_fixture:'Evidência de regressão'})[item.source_type]||'Indisponível';
   const activity=({integer_addition_fixture:'Adição inteira',crystallography_numeric_fixture:'Cristalografia quantitativa',
    bounded_addend_equality:'Adição inteira revisada',constant_speed_equality:'Movimento uniforme',trusted_reference_trace:'Previsão de traçado · sem execução'})[item.activity_type]||'Indisponível';
   const status=({ended:'Encerrado',active:'Em estudo',paused:'Pausado',not_started:'Não iniciado'})[item.status]||'Indisponível';
   for(const value of [item.title,`${item.subject} · ${item.topic}`,`Fonte: ${source} · versão ${item.source_version}; domínio ${item.domain_version}`,`Atividade: ${activity} · estado: ${status}`]){
    const p=document.createElement('p');p.textContent=value;article.append(p);
   }
   const button=document.createElement('button');button.type='button';button.textContent=({start:'Iniciar',resume:'Retomar',summary:'Ver resumo',unavailable:'Indisponível'})[item.action];
   button.dataset.unavailable=String(!item.available);button.onclick=()=>choose(item.id,item.entry_mode||'reading');article.append(button);
   if(workspace&&item.action==='start'){
    button.textContent='Ler trechos';button.dataset.entry='reading';
    const practice=document.createElement('button');practice.type='button';practice.textContent='Praticar primeiro';
    practice.dataset.entry='practice';practice.dataset.unavailable=String(!item.available);
    practice.onclick=()=>choose(item.id,'practice');article.append(practice);
   }
   cards.append(article);
  }
  el('pause-session').hidden=!catalog.active;
  if(catalog.notice==='navigation_interrupted')note('Troca interrompida. Nenhuma tentativa foi criada; selecione explicitamente o exercício.');
  else note('');
  filter.onchange();controls();document.documentElement.dataset.catalogReady='true';
  dispatchEvent(new Event('learning-os-catalog-refreshed'));
  if(!catalog.active)document.documentElement.dataset.sessionReady='true';
 }
 async function reconcile(identity){
  for(;;){
   try{const result=await call('/api/catalog/navigation',{headers:{...headers(),'X-Learning-OS-Request':identity}});
    if(['issued','interrupted'].includes(result.status)){await refresh();pending=false;controls();note('Troca não confirmada. O estado salvo foi preservado.');return;}
   }catch{}
   note('Fechando o contexto e conciliando a troca. Nenhum envio será repetido.');await new Promise(r=>setTimeout(r,1000));
  }
 }
 async function navigate(){
  if(pending||!catalog||local()?.pending())return;
  pending=true;controls();note('Fechando o contexto anterior. Aguarde a nova janela.');
  const identity=catalog.request_id;
  try{await call(target===null?'/api/catalog/pause':'/api/catalog/select',{method:'POST',
   headers:{...headers(),'X-Learning-OS-Request':identity},body:target===null?'':JSON.stringify({exercise:target,...(workspace?{entry:targetEntry}:{})})});}
  catch{await reconcile(identity);}
 }
 function choose(value,entry='reading'){
  if(pending||local()?.pending())return;target=value;targetEntry=entry;
  if(local()?.dirty())el('unsaved-dialog').showModal();else navigate();
 }
 el('pause-session').onclick=()=>choose(null);
 el('switch-cancel').onclick=()=>{el('unsaved-dialog').close();target=null;};
 el('switch-discard').onclick=()=>{el('unsaved-dialog').close();navigate();};
 el('switch-save').onclick=async()=>{el('unsaved-dialog').close();if(await local()?.save())navigate();else note('Rascunho não confirmado. A troca foi cancelada.');};
 setInterval(()=>{controls();for(const b of document.querySelectorAll('[data-unavailable="true"]'))b.disabled=true;},100);
 async function recover(){for(;;){try{await refresh();return;}catch{note('Conciliando o catálogo com o estado salvo. Nenhuma sessão foi alterada.');await new Promise(r=>setTimeout(r,1000));}}}
 controls();recover();
})();
