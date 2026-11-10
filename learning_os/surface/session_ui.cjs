// Injected only into the certified complete-session page. Never a file route.
(()=>{
  const fragment=location.hash.slice(1);
  if(fragment)sessionStorage.setItem('learning-os-session',fragment);
  history.replaceState(null,'','/');
  const capability=sessionStorage.getItem('learning-os-session')||'';
  const el=id=>document.getElementById(id);
  let state=null,busy=false,closing=false,sourceOk=false,dirty=false,authorizationTimer=null;
  const fields=()=>state?.form?state.form.map(f=>f.name):state?.parameters?.domain==='integer_addition_v1'?['total_matches']:['dhkl_nm','theta_deg','two_theta_deg'];
  const messages={incomplete:'Tentativa incompleta. Continue sua produção.',correct:'Verificação numérica aceita.',
    accepted:'Instrução aceita.',withheld:'Resposta retida. Sua produção foi preservada.',
    interrupted:'Operação interrompida. Continue explicitamente.',saved:'Rascunho salvo.',scheduled:'Data de revisão salva; nenhuma geração foi solicitada.',
    unsupported:'Esta lacuna não possui intervenção suportada neste marco. Encerre para registrar o resultado.',
    authorization_pending:'Aguardando autorização individual no supervisor local. Nenhuma chamada foi enviada.',
    authorization_cancelled:'Autorização cancelada. Sua produção foi preservada.'};
  const results={independent_numerical_success:'Sucesso numérico independente',assisted_correction:'Correção assistida',
    independent_trace_success:'Previsão independente de traçado',assisted_trace_correction:'Correção assistida de previsão',
    answer_exposed_trace_success:'Previsão com exposição prévia à resposta',
    incomplete_work:'Trabalho incompleto',unsupported_gap:'Lacuna sem intervenção suportada',incorrect_work:'Tentativa incorreta',
    safety_stop:'Sessão interrompida pelo portão de segurança',answer_exposed_numerical_success:'Acerto numérico com exposição prévia à resposta'};
  const headers=()=>({'Content-Type':'application/json','X-Learning-OS-Session':capability});
  const feedback=status=>status==='correct'&&state?.parameters?.domain==='python_trace_v1'?
    'Previsão de traçado verificada. Nenhum código executado.':messages[status];
  // Delivery deadlines only: aborting fetch NEVER cancels or repeats harness work.
  async function request(route,options={}){
    const began=performance.now();
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
    try{
      const r=await fetch(route,{cache:'no-store',...options,signal:controller.signal});
      if(!r.ok){const error=new Error('unavailable');error.responseReceived=true;error.httpStatus=r.status;throw error;}return await r.json();
    }finally{clearTimeout(timer);performance.measure('learning-os-http-'+(options.method==='POST'?'post':'get'),{start:began,end:performance.now()});}
  }
  const get=route=>request(route,{headers:headers()});
  const pause=()=>new Promise(resolve=>setTimeout(resolve,1000));
  async function recoverProgress(){
    for(;;){
      try{await refresh();return;}
      catch{el('status').textContent='Sincronizando com o estado salvo. Nenhum envio será repetido.';await pause();}
    }
  }
  async function awaitCommitted(identity){
    for(;;){
      try{
        const result=await request('/api/session/operation',{headers:{...headers(),'X-Learning-OS-Request':identity}});
        if(result.status==='done')return;
        el('status').textContent=result.status==='pending'?'Processando.':'Aguardando confirmação do envio. Nenhum envio será repetido.';
      }catch{el('status').textContent='Sincronizando com o estado salvo. Nenhum envio será repetido.';}
      await pause();
    }
  }
  function controls(){
    const permits=kind=>!busy&&!closing&&state&&state.operations.includes(kind);
    el('submit').disabled=!permits('attempt');el('continue').disabled=!permits('continue');
    el('stop').disabled=!permits('finish');el('ready').disabled=!permits('start')||!sourceOk;
    el('save-draft').disabled=!permits('draft');
    if(el('retry-source'))el('retry-source').disabled=busy||closing;
    for(const [id,kind] of [['review-novel','novel'],['review-candidate','novel'],['review-retrieve','retrieve'],['review-date','schedule'],['review-schedule','schedule']]){
      if(el(id))el(id).disabled=!permits(kind);
    }
    if(el('cancel-authorization'))el('cancel-authorization').disabled=!permits('cancel_authorization');
    for(const id of ['production',...fields()])if(el(id))el(id).disabled=!permits('attempt');
  }
  function text(parent,tag,value){const node=document.createElement(tag);node.textContent=value;parent.append(node);return node;}
  function formValues(){const values={};for(const key of fields()){
    const value=el(key).value.trim();if(value)values[key]=value;
  }return values;}
  function renderSummary(){
    const node=el('summary');node.replaceChildren();const s=state.summary;
    text(node,'p',results[s.result]||'Resultado preservado');
    text(node,'p',`Tentativas registradas: ${s.attempt_count}. Assistência: ${s.hint_level}.`);
    if(s.prior_answer_exposure)text(node,'p','Exposição prévia à resposta registrada; isso é separado da assistência H1. Este item não gera crédito independente.');
    if(s.prior_challenge_assistance)text(node,'p','O mesmo problema recebeu assistência em outra atividade. Renomear o item não cria evidência independente.');
    text(node,'p',s.verification_scope==='trusted_reference_trace_prediction_only'?
      'Apenas a previsão do trecho fixo de referência foi comparada. Seu código não foi executado; comportamento de programa próprio não foi avaliado.':
      'A checagem abrange valores numéricos e formato mínimo; entendimento conceitual não foi avaliado.');
    text(node,'p',s.independent_evidence_recorded?'Uma produção independente foi registrada.':'Não foi registrado crédito de produção independente.');
    text(node,'p',s.mastery_requirements_met?'Requisitos registrados atendidos.':'Maestria não estabelecida; ainda há evidência pendente.');
    for(const requirement of s.unmet_requirements)text(node,'p','Pendente: '+requirement);
    if(!state.review)text(node,'p','Revisão espaçada indisponível neste marco; nenhuma data foi criada.');
    if(s.reading_provenance==='legacy_unrecorded')text(node,'p','A leitura anterior desta sessão não foi registrada.');
  }
  function renderReviews(){
    if(!state.review)return;
    let panel=el('review-panel');
    if(!panel){
      panel=document.createElement('section');panel.id='review-panel';el('summary-panel').after(panel);
      text(panel,'h2','Evidências e revisão');const evidence=text(panel,'div','');evidence.id='review-evidence';
      const choice=text(panel,'select','');choice.id='review-candidate';choice.setAttribute('aria-label','Item novo aprovado');
      const novel=text(panel,'button','Fechar contexto e resolver item novo');novel.id='review-novel';
      novel.onclick=()=>operate('/api/session/novel',JSON.stringify({exercise:choice.value}));
      const retrieve=text(panel,'button','Fechar contexto e recuperar sem consulta');retrieve.id='review-retrieve';
      retrieve.onclick=()=>operate('/api/session/retrieve');
      const label=text(panel,'label','Escolha explicitamente a próxima revisão (horário local):');
      const date=text(label,'input','');date.id='review-date';date.type='datetime-local';
      const schedule=text(panel,'button','Salvar data escolhida');schedule.id='review-schedule';
      schedule.onclick=()=>{
        if(!date.value){el('status').textContent='Escolha uma data futura; nenhuma data é sugerida automaticamente.';return;}
        const value=new Date(date.value);
        if(!Number.isFinite(value.getTime())){el('status').textContent='Data inválida.';return;}
        operate('/api/session/schedule',JSON.stringify({due_at:value.toISOString()}));
      };
    }
    const review=state.review,node=el('review-evidence');node.replaceChildren();
    text(node,'p','Produção fechada, item novo e recuperação posterior exigem tentativas independentes distintas. Assistência e exposição continuam registradas.');
    const status={unavailable:'Revisão ainda não autorizada. Confira as provas pendentes no resumo.',
      choose_explicit_date:'Evidências exigidas registradas. Escolha uma data futura; isso não comprova compreensão conceitual.',
      scheduled:'Revisão agendada pela sua escolha.',due:'A data escolhida chegou. A recuperação ainda exige fechamento do contexto.',
      completed_choose_date:'Revisão registrada. Nenhuma nova data foi escolhida automaticamente.'};
    text(node,'p',status[review.status]||'Estado de revisão indisponível.');
    const roles={closed_production:'Produção fechada',novel_execution:'Item novo',later_retrieval:'Recuperação posterior',review:'Revisão explícita'};
    for(const evidence of review.evidence)text(node,'p',`${roles[evidence.role]||'Evidência'}: ${evidence.status}; independente: ${evidence.independent?'sim':'não'}; assistência: ${evidence.hint_level}.`);
    if(!review.can_retrieve)text(node,'p','Recuperação posterior exige outra abertura do aplicativo após a conclusão das provas, sem consulta à resposta nem assistência no mesmo problema.');
    for(const schedule of review.schedules){
      text(node,'p',`Data escolhida: ${new Date(schedule.due_at).toLocaleString('pt-BR')} (${schedule.due_at}).`);
      if(schedule.outcome)text(node,'p',`Resultado da revisão: ${schedule.outcome.result}; elegibilidade independente: ${schedule.outcome.eligible?'sim':'não'}. Isso não cria outro slot nem apaga provas anteriores.`);
    }
    const choice=el('review-candidate'),previous=choice.value;choice.replaceChildren();
    for(const candidate of review.novel_candidates){const option=text(choice,'option',candidate.title+' · '+candidate.logical_id);option.value=candidate.id;}
    if(review.novel_candidates.some(c=>c.id===previous))choice.value=previous;
    choice.hidden=el('review-novel').hidden=!review.novel_candidates.length;
    el('review-retrieve').hidden=!state.operations.includes('retrieve');
    el('review-date').parentElement.hidden=el('review-schedule').hidden=!review.can_schedule;
  }
  async function refresh(){
    state=await get('/api/session/progress');
    if(state.phase!=='ClosedAttempt')dirty=false;
    el('target').textContent=state.target;
    const p=state.parameters;
    if(p.domain==='integer_addition_v2')el('parameters').textContent=`Grupos: ${p.operands.join(', ')}. Informe a igualdade com as parcelas e o total inteiro.`;
    else if(p.domain==='uniform_motion_v1')el('parameters').textContent=`Velocidade constante: ${p.speed_m_s} m/s; duração: ${p.duration_s} s. Registre sua conta e a unidade no texto.`;
    else if(p.domain==='python_trace_v1'){
      el('parameters').textContent='Trecho da questão (entrada pública). Preveja sem executar; separe os valores por vírgula.';
      el('reference-code').textContent=p.reference_code;el('reference-code').hidden=false;
    }else el('parameters').textContent=p.domain==='integer_addition_v1'?`Grupos: ${p.groups.join(', ')} ${p.unit}. Informe a soma e o total.`:`Cobre (${p.material}), estrutura ${p.structure}. a = ${p.a_nm.replace('.',',')} nm; planos (${p.hkl.join('')}); λ = ${p.wavelength_nm.replace('.',',')} nm; n = ${p.order}.`;
    el('phase').textContent=(state.stopped?'Sessão encerrada':state.phase)+' · '+state.hint_level;
    el('instructions').replaceChildren();
    for(const instruction of state.instructions)text(el('instructions'),'li',instruction);
    const practiceInput=state.entry_mode==='practice'&&state.phase==='Input'&&!state.stopped;
    el('reading').hidden=!(state.source_available||practiceInput);sourceOk=false;el('source').replaceChildren();
    el('ready').textContent=practiceInput?'Fechar contexto e tentar':'Fechar fonte e tentar';
    el('attempt').hidden=state.phase!=='ClosedAttempt'||state.stopped;
    el('draft-controls').hidden=el('attempt').hidden;
    el('continue').hidden=!state.operations.includes('continue');
    el('stop').textContent='Encerrar sessão';
    el('work-panel').hidden=state.submitted_work.length===0;el('work').replaceChildren();
    for(const work of state.submitted_work){
      text(el('work'),'p',`${work.kind==='initial'?'Tentativa inicial':'Nova tentativa'} · ${work.status} · ${work.hint_level}`);
      text(el('work'),'pre',work.production);
      text(el('work'),'pre',Object.entries(work.values).map(([key,value])=>key+' = '+value).join('\n'));
    }
    if(!dirty){el('production').value=state.draft.production;for(const key of fields())el(key).value=state.draft.values[key]||'';}
    el('saved').textContent=dirty?'Alterações não salvas.':state.draft.revision?'Rascunho salvo.':'Nenhum rascunho salvo.';
    el('summary-panel').hidden=!state.stopped;if(state.stopped)renderSummary();
    renderReviews();
    el('status').textContent=state.stopped?'':feedback(state.last_receipt?.status)||feedback(state.attempt_status)||'';
    clearTimeout(authorizationTimer);
    if(state.authorization){
      let panel=el('authorization');
      if(!panel){
        panel=document.createElement('section');panel.id='authorization';el('status').after(panel);
        text(panel,'p','');const button=text(panel,'button','Cancelar solicitação');button.id='cancel-authorization';
        button.addEventListener('click',()=>operate('/api/session/cancel-authorization'));
      }
      const a=state.authorization,pending=['pending','running'].includes(a.status);
      panel.hidden=state.stopped||!pending;
      panel.querySelector('p').textContent=`Aprovação individual apenas no supervisor local. Estimativa: US$ ${(a.estimated_micro_usd/1000000).toFixed(6)}; não é teto de fatura. Pedido ${a.request_sha256}.`;
      if(a.status==='pending')el('status').textContent=messages.authorization_pending;
      if(a.status==='running')el('status').textContent='Solicitação autorizada em andamento. Nenhum envio será repetido.';
      if(a.status==='accepted')el('status').textContent=messages.accepted;
      if(['expired','cancelled','withheld'].includes(a.status))el('status').textContent='Solicitação encerrada sem nova geração automática. Sua produção foi preservada.';
      // Read-only reconciliation. Neither polling, refresh nor reconnect can
      // authorize or POST generation. Keep controls bound to server operations.
      if(pending)authorizationTimer=setTimeout(async()=>{
        if(!busy&&!closing){try{await refresh();}catch{authorizationTimer=setTimeout(()=>recoverProgress(),2000);}}
        else authorizationTimer=setTimeout(()=>recoverProgress(),2000);
      },2000);
    }
    let source=null,sourceDenied=false;
    if(state.source_available){
      try{source=await get('/api/session/source');}
      catch(error){if(error.httpStatus!==403)throw error;sourceDenied=true;}
    }
    let retrySource=el('retry-source');
    if(!retrySource){
      retrySource=text(el('status').parentElement,'button','Reverificar acesso à fonte');
      retrySource.id='retry-source';retrySource.type='button';
      retrySource.onclick=async()=>{
        if(busy||closing)return;busy=true;controls();
        try{await recoverProgress();}finally{busy=false;controls();}
      };
    }
    retrySource.hidden=!sourceDenied;
    if(sourceDenied)el('status').textContent='Fonte indisponível. O início da tentativa permanece bloqueado. Reverifique o acesso quando o material autorizado estiver disponível.';
    if(source){
      if(source.derived_statement){
        text(el('source'),'p','Prática gerada por regra e revisada; não é um enunciado verbatim do PDF.');
        text(el('source'),'pre',source.derived_statement);
        text(el('source'),'p','Os trechos abaixo pertencem ao material de referência original.');
      }
      text(el('source'),'p',source.source.label);text(el('source'),'p',source.translation?'Fonte única · camada textual · enunciado exato':'Fonte única · extração manual · trechos exatos');
      for(const evidence of source.evidence){
        text(el('source'),'pre',evidence.verbatim);
        text(el('source'),'small',`Caracteres ${evidence.locator.start}–${evidence.locator.end}; confiança de extração ${evidence.confidence}.`);
      }
      if(source.translation){
        text(el('source'),'p',source.translation_label);text(el('source'),'pre',source.translation);
        text(el('source'),'p',state.form?`PDF ${source.evidence[0].locator.pdf_page} · página impressa ${source.printed_page||'não revisada'}. A resolução permanece privada.`:'PDF 25 · página impressa 9. A resolução permanece privada.');
      }
      for(const claim of state.workspace?source.synthesis||[]:[]){
        text(el('source'),'p',claim.label);text(el('source'),'pre',claim.normalized_text);
        const labels={single_source:'Fonte única',common:'Concordância entre fontes verificadas',repeated_lineage:'Fontes repetidas ou derivadas',
          corroboration_unchecked:'Corroboração não verificada',conflict:'Conflito entre fontes',ambiguous:'Suporte ambíguo',
          visual_unresolved:'Evidência visual pendente',extract_incomplete:'Extração incompleta'};
        text(el('source'),'small',`${labels[claim.support_status]||'Suporte não verificado'} · força ${claim.support_strength}. `+
          'Sustentação de fonte não é verdade no mundo nem evidência de domínio do aprendiz.');
      }
      for(const comparison of state.workspace?source.reviewed_comparisons||[]:[]){
        text(el('source'),'p',comparison.label);text(el('source'),'pre',comparison.normalized_text);
        text(el('source'),'small',`Status derivado: ${comparison.assessment.support_status}; força ${comparison.assessment.support_strength}. Revisão ${comparison.hash}.`);
        for(const evidence of comparison.evidence){
          text(el('source'),'p',`${evidence.source_label} · original · PDF ${evidence.locator.pdf_page} · caracteres ${evidence.locator.start}–${evidence.locator.end}.`);
          text(el('source'),'pre',evidence.original);text(el('source'),'small','Âncora revisada: '+evidence.anchor);
        }
      }
      sourceOk=true;
    }
    if(practiceInput){
      text(el('source'),'p','Entrada por exercício. Nenhum trecho foi aberto nesta janela. O contexto será destruído antes da tentativa; exposições anteriores continuam registradas.');
      sourceOk=true;
    }
    if(state.workspace)dispatchEvent(new CustomEvent('learning-os-session-refreshed',{detail:state.workspace}));
    controls();document.documentElement.dataset.sessionReady='true';
  }
  async function operate(route,body=''){
    if(busy||closing||!state)return;busy=true;controls();el('status').textContent='Processando.';
    const began=performance.now();
    try{
      const identity=state.request_id;
      let receipt=null;
      try{receipt=await request(route,{method:'POST',headers:{...headers(),'X-Learning-OS-Request':identity},body});}
      catch(error){
        if(error.responseReceived){
          await recoverProgress();el('status').textContent='Operação recusada. Estado salvo restaurado; nenhum envio foi repetido.';return;
        }
        await awaitCommitted(identity);
      }
      if(receipt?.status==='closure_pending'){
        closing=true;el('source').replaceChildren();sourceOk=false;el('status').textContent='Fechando a fonte e verificando a janela.';return;
      }
      // Only a server receipt or journal commit permits an authoritative refresh.
      // No optimistic phase change, automatic POST replay or model regeneration.
      await recoverProgress();
      receipt=receipt||state.last_receipt;
      if(receipt?.status!=='withheld'){dirty=false;await recoverProgress();}
      el('status').textContent=feedback(receipt?.status)||'Operação concluída.';
    }catch{
      // Refresh the issued operation identity after a conflicting/stale request;
      // never repeat the failed POST or any model generation automatically.
      await recoverProgress();
      el('status').textContent='Operação indisponível. O trabalho já enviado permanece preservado.';
    }
    finally{busy=false;controls();performance.measure('learning-os-operation',{start:began,end:performance.now()});}
  }
  el('attempt').addEventListener('input',()=>{dirty=true;el('saved').textContent='Alterações não salvas.';});
  el('attempt').addEventListener('submit',event=>{
    event.preventDefault();const values=formValues();
    for(const key of Object.keys(values)){
      const field=state.form?.find(f=>f.name===key);
      if(field?.representation==='integer_sequence'){
        if(!/^[0-9]{1,7}(?:\s*,\s*[0-9]{1,7}){0,3}$/.test(values[key])){el('status').textContent='Use uma lista de inteiros separados por vírgula, sem executar código.';return;}
        continue;
      }
      if(field?.representation==='integer'&&!/^[0-9]+$/.test(values[key])){el('status').textContent='Use um inteiro sem unidades no campo.';return;}
      if(!/^[-+]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(values[key])){el('status').textContent='Use números com vírgula ou ponto decimal, sem unidades nos campos.';return;}
      values[key]=values[key].replace(',','.');
    }
    operate('/api/attempt',JSON.stringify({production:el('production').value,values}));
  });
  el('save-draft').addEventListener('click',()=>operate('/api/session/draft',JSON.stringify({revision:state.draft.revision,production:el('production').value,values:formValues()})));
  el('ready').addEventListener('click',()=>operate('/api/session/start'));
  el('continue').addEventListener('click',()=>operate('/api/continue'));
  el('stop').addEventListener('click',()=>operate('/api/session/finish'));
  // UI hints only. The server separately checks pending journal operations and
  // owns navigation authorization; these flags can never commit a switch.
  window.learningOSNavigation={pending:()=>busy||closing,dirty:()=>dirty,
    authorizing:()=>['pending','running'].includes(state?.authorization?.status),
    save:async()=>{await operate('/api/session/draft',JSON.stringify({revision:state.draft.revision,
      production:el('production').value,values:formValues()}));return !dirty;}};
  addEventListener('pagehide',()=>{el('source').replaceChildren();sourceOk=false;});
  // A refresh during a worker run can time out while the coordinator lock is
  // held. Keep all actions disabled until a full authoritative read succeeds.
  busy=true;controls();recoverProgress().finally(()=>{busy=false;controls();});
})();
