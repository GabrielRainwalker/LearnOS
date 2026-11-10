// Read-only public projections. Filters select approved records, never policy.
(()=>{
 const panel=document.getElementById('catalog-panel'),el=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
 const section=el('section');section.id='workspace-panel';
 section.append(el('h2','Seu estudo'),el('p','Tutor sintético offline. Resultados numéricos não comprovam compreensão conceitual.'));
 const selectors={};
 for(const [key,label] of [['goal','Meta aprovada'],['material','Material aprovado'],['activity','Atividade suportada']]){
  const l=el('label',label),select=el('select');select.id='workspace-'+key;
  select.setAttribute('aria-label',label);l.append(select);section.append(l);selectors[key]=select;
 }
 const progress=el('div');progress.id='workspace-progress';section.append(progress);
 // Asynchronous progress must never move actionable controls between pointer
 // down and pointer up. Keep the growing view below all session/catalog actions.
 const notice=el('p');notice.id='workspace-notice';section.append(notice);
 const retry=el('button','Atualizar visão de estudo');retry.id='workspace-refresh';retry.type='button';
 retry.hidden=!!document.getElementById('attempt');retry.onclick=refresh;section.append(retry);
 document.querySelector('script').before(section);
 let data=null,refreshing=false;
 function filter(){
  if(!data)return;
  const subject=document.getElementById('catalog-filter').value;
  const selected=data.activities.filter(a=>(!subject||a.subject===subject)&&
   (!selectors.goal.value||a.id===selectors.goal.value)&&(!selectors.material.value||a.id===selectors.material.value)&&
   (!selectors.activity.value||a.activity===selectors.activity.value));
  const ids=new Set(selected.map(a=>a.logical_id));
  for(const card of document.querySelectorAll('[data-exercise]'))card.hidden=!ids.has(card.dataset.exercise);
 }
 function render(){
  if(!data)return;
  for(const [key,select] of Object.entries(selectors)){
   const previous=select.value;select.replaceChildren();const any=el('option','Todas as opções');any.value='';select.append(any);
   const seen=new Set();
   for(const a of data.activities){
    const value=key==='activity'?a.activity:a.id;if(seen.has(value))continue;seen.add(value);
    const label=key==='goal'?a.goal:key==='material'?`${a.reading?.label||'Fonte indisponível'} · versão ${a.material_version}`:
     ({integer_addition_fixture:'Adição inteira',crystallography_numeric_fixture:'Cristalografia quantitativa',
       bounded_addend_equality:'Adição inteira revisada',constant_speed_equality:'Movimento uniforme',trusted_reference_trace:'Previsão de traçado · sem execução'})[a.activity]||'Não suportada';
    const option=el('option',label);option.value=value;select.append(option);
   }
   select.value=seen.has(previous)?previous:'';select.onchange=filter;
  }
  progress.replaceChildren();
  for(const a of data.activities){
   const p=a.progress,article=el('article');article.dataset.workspaceExercise=a.logical_id;
   article.append(el('h3',a.title),el('p',`Meta: ${a.goal} · retenção: ${a.retention}`));
   const production=p.verification_scope==='trusted_reference_trace_prediction_only'?`${p.independent_trace_predictions} previsão(ões) independente(s); nenhum código executado`:`${p.independent_numeric_successes} acerto(s) numérico(s) independente(s)`;
   article.append(el('p',`${p.attempt_count} tentativa(s); ${production}; ${p.assisted_corrections} correção(ões) assistida(s). Nível: ${p.hint_level}.`));
   article.append(el('p',p.prior_answer_exposure?'Exposição prévia à resposta registrada.':'Nenhuma exposição prévia à resposta registrada neste exercício.'));
   if(p.prior_challenge_assistance)article.append(el('p','Assistência anterior no mesmo problema; renomear o item não cria independência.'));
   if(a.reading){
    article.append(el('p',a.reading.authority==='regression_only'?'Trechos de regressão; não são autoridade de curso.':'Enunciado aprovado; resolução privada.'));
    for(const l of a.reading.locators)article.append(el('p',`${l.pdf_page?`PDF ${l.pdf_page} · página impressa ${l.printed_page||'não revisada'} · `:''}caracteres ${l.start}–${l.end}.`));
   }
   if(p.unmet_requirements.length)article.append(el('p','Evidência pendente: '+p.unmet_requirements.join('; ')+'.'));
   if(a.next_action)article.append(el('p','Próximo passo: '+a.next_action.label));
   for(const date of p.review_dates||[])article.append(el('p','Revisão escolhida: '+new Date(date).toLocaleString('pt-BR')+' ('+date+').'));
   if(a.reading?.recommendation==='optional_before_closed_attempt')article.append(el('p','Leitura opcional nas referências acima, antes da tentativa fechada.'));
   else if(a.reading?.recommendation==='closed_unavailable')article.append(el('p','Os localizadores não reabrem a fonte. Durante esta tentativa, continue sem consultar os trechos.'));
   progress.append(article);
  }
  notice.textContent=data.review_notice+' Execução de código do aprendiz e resolução geral de exercícios continuam indisponíveis.';
  document.getElementById('catalog-filter').addEventListener('change',filter);filter();
  document.documentElement.dataset.workspaceReady='true';
 }
 async function refresh(){
  // Active sessions receive this view in the already serialized progress read.
  // A competing background GET must not cause a legitimate POST to be refused.
  if(document.getElementById('attempt')||refreshing)return;
  refreshing=true;retry.disabled=true;
  try{
   const c=new AbortController(),timer=setTimeout(()=>c.abort(),5000);
   try{
    const r=await fetch('/api/workspace',{cache:'no-store',signal:c.signal,headers:{'X-Learning-OS-Session':sessionStorage.getItem('learning-os-session')||''}});
    if(!r.ok)throw Error('unavailable');data=await r.json();render();
   }finally{clearTimeout(timer);}
  }catch{notice.textContent='Visão de progresso indisponível. Nenhuma operação foi reenviada.';}
  finally{refreshing=false;retry.disabled=false;}
 }
 addEventListener('learning-os-catalog-refreshed',refresh);
 addEventListener('learning-os-session-refreshed',event=>{if(event.detail){data=event.detail;render();}});
 refresh();
})();
