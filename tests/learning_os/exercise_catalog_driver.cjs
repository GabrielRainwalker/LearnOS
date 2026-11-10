const assert=require('assert'),readline=require('readline');
const {openOwnedBrowser}=require('../../learning_os/surface/owned_browser.cjs');
(async()=>{
 const lines=readline.createInterface({input:process.stdin,terminal:false}),it=lines[Symbol.asyncIterator]();
 const next=async()=>{const v=await it.next();if(v.done)throw Error('disconnected');return v.value;};
 assert.equal(await next(),'RUN');const spec=JSON.parse(await next()),owned=await openOwnedBrowser(spec),page=owned.page;
 let observedResponses=0;
 const logs=[];page.on('console',v=>logs.push(v.text()));page.on('pageerror',v=>logs.push(v.name));
 owned.context.on('response',()=>{observedResponses++;});
 const say=v=>process.stdout.write(JSON.stringify(v)+'\n');say({event:'ready'});
 const idle=async()=>{await page.waitForFunction(()=>document.documentElement.dataset.sessionReady==='true'&&document.documentElement.dataset.catalogReady==='true');
  if(await page.locator('#submit').count())await page.waitForFunction(()=>!window.learningOSNavigation?.pending());};
 let uncertain=false;
 for(;;){
  const raw=await next();if(raw==='close'){await owned.close();say({event:uncertain?'uncertain_close':'closed'});lines.close();process.stdin.destroy();return;}
  const input=JSON.parse(raw),checks=[],check=(label,value)=>{assert.ok(value,label);checks.push(label);};
  if(!['pending','reload_processing'].includes(input.action))await idle();
  if(input.action==='select'||input.action==='pause'){
   let locator=input.action==='pause'?page.locator('#pause-session'):page.locator(`[data-exercise="${input.exercise}"] button${input.entry?'[data-entry="'+input.entry+'"]':''}`);
   if(input.action==='select'&&input.entry&&await locator.count()===0)locator=page.locator(`[data-exercise="${input.exercise}"] button`).first();
   if(input.disconnect)await page.route('**/api/catalog/select',async route=>{await route.fetch().catch(()=>{});await route.abort().catch(()=>{});},{times:1});
   if(input.duplicate)await locator.evaluate(button=>{button.click();button.click();});else await locator.click();
   if(input.choice){await page.locator('#unsaved-dialog').waitFor({state:'visible'});check('unsaved_dialog_visible',true);
    await page.locator('#switch-'+input.choice).click();
    if(input.choice==='cancel'){check('cancel_keeps_context',await page.locator('#unsaved-dialog').isHidden());say({event:'checked',checks});}
   }
   continue;
  }
  if(input.action==='start'){await page.locator('#ready').click();continue;}
  if(input.action==='novel'){
   await page.locator('#review-candidate').selectOption({label:input.label});
   await page.locator('#review-novel').click();continue;
  }
  if(input.action==='retrieve'){await page.locator('#review-retrieve').click();continue;}
  if(input.action==='review_status'){
   const panel=await page.locator('#review-panel').textContent();
   check('review_status_grounded',panel.includes(input.expected));
   check('no_automatic_date',await page.locator('#review-date').inputValue()==='');
   if(input.retrieve!==undefined)check('retrieval_authority_visible',await page.locator('#review-retrieve').isVisible()===input.retrieve);
   if(input.novel!==undefined)check('novel_authority_visible',await page.locator('#review-novel').isVisible()===input.novel);
   if(input.mastered!==undefined)check('historical_mastery_scope',(await page.locator('#summary').textContent()).includes(input.mastered?'Requisitos registrados atendidos.':'Maestria não estabelecida'));
   say({event:'checked',checks});continue;
  }
  if(input.action==='review_context'){
   const result=await page.evaluate(async()=>{
    const headers={'X-Learning-OS-Session':sessionStorage.getItem('learning-os-session')||''};
    const response=await fetch('/api/session/progress',{cache:'no-store',headers});
    return {ok:response.ok,data:await response.json()};
   });
   check('closed_review_progress_admitted',result.ok);const current=result.data;
   check('only_fresh_attempt_work',current.submitted_work.length===0);
   check('no_old_draft_prefill',current.draft.production===''&&Object.keys(current.draft.values).length===0);
   const delivered=JSON.stringify(current)+(await page.content());
   for(const value of input.absent||[])check('no_prior_production_'+checks.length,!delivered.includes(value));
   for(const value of input.instructions_absent||[])check('no_prior_scaffolding_'+checks.length,!current.instructions.includes(value));
   check('no_old_work_panel',await page.locator('#work-panel').isHidden());
   check('form_remains_server_authorized',await page.locator('#submit').isEnabled());
   say({event:'checked',checks});continue;
  }
  if(input.action==='replay_prior_action'){
   const result=await page.evaluate(async input=>{
    const headers={'Content-Type':'application/json','X-Learning-OS-Session':sessionStorage.getItem('learning-os-session')||'',
                   'X-Learning-OS-Request':input.identity};
    const response=await fetch('/api/attempt',{method:'POST',cache:'no-store',headers,body:input.body});
    return {status:response.status,body:await response.text()};
   },input);
   check('prior_context_post_refused',result.status===400);
   check('old_hint_receipt_not_delivered',!result.body.includes(input.old_hint));
   check('current_attempt_still_enabled',await page.locator('#submit').isEnabled());
   say({event:'checked',checks});continue;
  }
  if(input.action==='schedule_review'){
   await page.locator('#review-date').fill(input.date);await page.locator('#review-schedule').click();await idle();
   check('explicit_date_saved',(await page.locator('#status').textContent()).includes('Data de revisão salva'));
   check('review_date_visible',(await page.locator('#review-evidence').textContent()).includes('Data escolhida:'));
   say({event:'checked',checks});continue;
  }
  if(input.action==='review_finish'){
   await page.locator('#stop').click();await idle();
   check('review_summary_visible',await page.locator('#summary-panel').isVisible());
   say({event:'checked',checks});continue;
  }
  if(input.action==='cards'){
   check('two_public_cards',await page.locator('[data-exercise]').count()===2);
   for(const [id,title] of [['ponder-item-1','Ponder'],['kiselev-p25-addition','Kiselev']])check('card_'+title,(await page.locator(`[data-exercise="${id}"]`).textContent()).includes(title));
   check('public_metadata',(await page.locator('#exercise-cards').textContent()).includes('versão 1'));
   await page.locator('#catalog-filter').selectOption('Matemática');
   check('local_subject_filter',await page.locator('[data-exercise="ponder-item-1"]').isHidden()&&await page.locator('[data-exercise="kiselev-p25-addition"]').isVisible());
   await page.locator('#catalog-filter').selectOption('');
   check('filter_restores_both_cards',await page.locator('[data-exercise="ponder-item-1"]').isVisible());
  }else if(input.action==='recover_workspace'){
   await page.waitForFunction(()=>document.getElementById('workspace-notice').textContent.includes('indisponível'));
   check('failed_workspace_read_keeps_selection_disabled',await page.locator('[data-exercise="ponder-item-1"] button').first().isDisabled());
   check('safe_workspace_failure',!(await page.content()).includes('SYNTHETIC_PRIVATE_SENTINEL'));
   await page.locator('#workspace-refresh').click();
   await page.waitForFunction(()=>document.documentElement.dataset.workspaceReady==='true');
   check('read_only_recovery_restores_workspace',true);
  }else if(input.action==='workspace'){
   await page.waitForFunction(()=>document.documentElement.dataset.workspaceReady==='true');
   check('approved_goal_choices',await page.locator('#workspace-goal option').count()===3);
   check('approved_material_choices',await page.locator('#workspace-material option').count()===3);
   check('supported_activity_choices',await page.locator('#workspace-activity option').count()===3);
   check('exact_pdf_locator',(await page.locator('#workspace-progress').textContent()).includes('PDF 25 · página impressa 9 · caracteres 338–471'));
   check('regression_authority_disclosed',(await page.locator('#workspace-progress').textContent()).includes('não são autoridade de curso'));
   check('no_invented_review_dates',(await page.locator('#workspace-notice').textContent()).includes('Sem agenda'));
   await page.locator('#workspace-activity').selectOption('integer_addition_fixture');
   check('activity_filter_is_selection_only',await page.locator('[data-exercise="kiselev-p25-addition"]').isVisible()&&await page.locator('[data-exercise="ponder-item-1"]').isHidden());
   await page.locator('#workspace-activity').selectOption('');
  }else if(input.action==='practice'){
   check('practice_disclosed',(await page.locator('#source').textContent()).includes('Nenhum trecho foi aberto'));
   check('no_formula_in_practice_reading',!(await page.locator('#source').textContent()).includes('sin'));
   check('server_admitted_closure_control',await page.locator('#ready').isEnabled());
   check('not_yet_attempting',(await page.locator('#phase').textContent()).startsWith('Input'));
  }else if(input.action==='workspace_refresh_stability'){
   const box=await page.locator('#stop').boundingBox();
   let outgoing=0;const listener=r=>{if(new URL(r.url()).pathname==='/api/workspace')outgoing++;};page.on('request',listener);
   await page.evaluate(async()=>{
    const headers={'X-Learning-OS-Session':sessionStorage.getItem('learning-os-session')||''};
    const state=await (await fetch('/api/session/progress',{cache:'no-store',headers})).json();
    dispatchEvent(new CustomEvent('learning-os-session-refreshed',{detail:state.workspace}));
   });
   const after=await page.locator('#stop').boundingBox();page.off('request',listener);
   check('no_competing_workspace_request',outgoing===0);
   check('action_control_not_displaced',box.x===after.x&&box.y===after.y);
   check('server_authorized_finish_remains_enabled',await page.locator('#stop').isEnabled());
  }else if(input.action==='view'){
   check('correct_domain_form',await page.locator(input.domain==='a'?'#total_matches':'#two_theta_deg').count()===1);
   check('other_domain_form_absent',await page.locator(input.domain==='a'?'#theta_deg':'#total_matches').count()===0);
   if(input.production!==undefined)check('confirmed_draft',await page.locator('#production').inputValue()===input.production);
   if(input.phase)check('authoritative_phase',(await page.locator('#phase').textContent()).startsWith(input.phase));
   await page.waitForFunction(()=>!document.getElementById('pause-session').disabled);
   check('navigation_reconciled',true);
   if(input.absent)check('no_other_work',!(await page.content()).includes(input.absent));
  }else if(input.action==='source_layers'){
   const source=await page.locator('#source').textContent();
   if(input.closed){check('source_and_synthesis_hidden_after_closure',source==='');}
   else{
    check('registered_synthesis_separate',source.includes('Síntese registrada; não substitui o texto original.'));
    check('support_not_truth_or_mastery',source.includes('Sustentação de fonte não é verdade no mundo'));
    check('no_unearned_common_status',!source.includes('Concordância entre fontes verificadas'));
   }
  }else if(input.action==='comparison'){
   const source=await page.locator('#source').textContent();
   check('reviewed_comparison_visible',source.includes('Comparação de fontes revisada'));
   check('support_status_visible',source.includes('Status derivado: '+input.expected));
   check('both_originals_preserved',source.includes('READING: d = v * t')&&source.includes('READING: 2*d = 2*v*t'));
   check('source_pages_anchored',source.includes('Âncora revisada:')&&source.includes('PDF 1'));
   check('no_private_solution',!source.includes('PRIVATE SOLUTION'));
   check('deterministic_next_step_visible',(await page.locator('#workspace-progress').textContent()).includes('Próximo passo:'));
  }else if(input.action==='library_view'){
   check('specific_library_form',await page.locator('#'+input.field).count()===1);
   if(input.field==='distance_m'){
    const parameters=await page.locator('#parameters').textContent();
    check('no_unauthorized_physics_formula',!['velocidade * tempo','velocidade × tempo','d = v','distance ='].some(value=>parameters.includes(value)));
   }
   check('legacy_form_absent',await page.locator('#dhkl_nm,#total_matches').count()===0);
   if(input.phase)check('library_authoritative_phase',(await page.locator('#phase').textContent()).startsWith(input.phase));
   if(input.production!==undefined)check('library_draft_restored',await page.locator('#production').inputValue()===input.production);
   if(input.field==='trace'){
    check('public_reference_code_only',(await page.locator('#reference-code').textContent()).includes(input.reference||'for increment in [3, 4]:'));
    check('prediction_not_execution',(await page.locator('#parameters').textContent()).includes('sem executar'));
   }
   check('no_private_solution',(await page.content()).includes('SOLUTION:')===false);
  }else if(input.action==='library_finish'){
   await page.locator('#stop').click();await idle();
   check('library_summary_visible',await page.locator('#summary-panel').isVisible());
   const summary=await page.locator('#summary').textContent();
   check('library_summary_result',summary.includes(input.expected));
   check('library_no_unearned_mastery',summary.includes('Maestria não estabelecida'));
   if(input.trace)check('summary_no_program_execution_claim',summary.includes('Seu código não foi executado'));
  }else if(['fill','save','submit','begin_submit'].includes(input.action)){
   await page.locator('#production').fill(input.data.production);
   for(const key of ['total_matches','dhkl_nm','theta_deg','two_theta_deg','total','distance_m','trace'])if(await page.locator('#'+key).count())await page.locator('#'+key).fill(String(input.data.values[key]??''));
   if(input.action==='begin_submit'){
    await page.locator('#submit').click();await page.waitForFunction(()=>window.learningOSNavigation.pending());check('operation_running',true);
   }else if(input.action!=='fill'){await page.locator(input.action==='save'?'#save-draft':'#submit').click();await idle();
    check('operation_reconciled',(await page.locator('#status').textContent())!=='Processando.');
    if(input.action==='save')check('draft_confirmed',(await page.locator('#saved').textContent()).includes('Rascunho salvo'));
    if(input.status)check('safe_status',(await page.locator('#status').textContent()).includes(input.status));
   }else check('local_unsaved_marker',(await page.locator('#saved').textContent()).includes('não salvas'));
  }else if(input.action==='pending'){
   check('no_premature_navigation',await page.locator('#pause-session').isDisabled());
   check('no_client_phase_invention',await page.locator('#submit').isDisabled());
  }else if(input.action==='authorization'){
   await page.locator('#authorization').waitFor({state:'visible'});
   check('pending_without_processing',(await page.locator('#status').textContent()).includes('Aguardando autorização'));
   check('no_premature_attempt',await page.locator('#submit').isDisabled());
   check('pending_has_recovery',await page.locator('#cancel-authorization').isEnabled()&&await page.locator('#stop').isEnabled());
   check('no_browser_approval',await page.locator('[id*=approve],[id*=authorize]').count()===0);
   check('risk_disclosed',(await page.locator('#authorization').textContent()).includes('não é teto de fatura'));
   check('pending_is_not_busy',!(await page.evaluate(()=>window.learningOSNavigation.pending())));
  }else if(input.action==='await_authorization'){
   await page.waitForFunction(accepted=>accepted?document.getElementById('phase').textContent.startsWith('Intervene')&&document.getElementById('status').textContent==='Instrução aceita.':document.getElementById('status').textContent.includes('encerrada sem nova geração'),input.accepted,{timeout:60000});
   check('automatic_readonly_reconciliation',true);
   check('no_stuck_processing',(await page.locator('#status').textContent())!=='Processando.');
   if(input.accepted)check('canonical_h1_only',(await page.locator('#instructions').textContent()).includes('Considere a relação entre os ângulos.'));
  }else if(input.action==='cancel_authorization'){
   await page.locator('#cancel-authorization').click();await idle();
   check('cancel_confirmed',(await page.locator('#status').textContent()).includes('cancelada'));
  }else if(input.action==='continue'){
   await page.locator('#continue').click();await idle();check('retry_form_automatic',await page.locator('#attempt').isVisible());
   check('assistance_kept',(await page.locator('#phase').textContent()).includes(input.hint||'H1'));
  }else if(input.action==='finish'){
   await page.locator('#stop').click();await idle();check('summary_only',await page.locator('#summary-panel').isVisible());
   check('no_unearned_mastery',(await page.locator('#summary').textContent()).includes('Maestria não estabelecida'));
  }else if(input.action==='reload_processing'){
   await page.reload({waitUntil:'domcontentloaded'});check('refresh_during_unresolved_work',true);
  }else if(input.action==='reload'){
   await page.reload();await idle();check('refresh_authoritative',true);
  }else if(input.action==='popup'){
   await page.evaluate(()=>window.open('/'));await page.waitForTimeout(300);check('popup_in_owned_context',owned.context.pages().length>1);
  }else if(input.action==='uncertain'){
   uncertain=true;check('uncertain_closure_armed',true);
  }else if(input.action==='inspect'){
   const diagnostic=setTimeout(()=>say({event:'failed',type:'Timeout',check:'output_inspection_timeout'}),50000);
   // Response.text() is not a complete witness after Chrome aborts a GET.
   // Inspect the passive server socket-write witness, including partial writes,
   // in addition to actual DOM/console/storage. It never changes traffic.
   const witness=input.output_witness;
   assert.ok(witness&&witness.complete===true&&witness.responses>=observedResponses,'socket_capture_incomplete');
   const text=(await page.content())+logs.join('')+witness.text;
   clearTimeout(diagnostic);
   check('no_private_output',!['UNSAFE_RUNTIME_SOURCE_SENTINEL','GOLD_SENTINEL','internal_notes','verification_json','There were','worked_solution'].some(v=>text.includes(v)));
   if(input.absent)check('no_cross_exercise_response',!text.includes(input.absent));
   check('no_active_markup',await page.locator('img,iframe,video,[data-reasoning],[data-stream]').count()===0);
   check('no_external_traffic',owned.external()===0);
   const storage=await page.evaluate(async()=>({session:Object.keys(sessionStorage),local:Object.keys(localStorage),cache:await caches.keys(),history:history.length,cookie:document.cookie}));
   check('no_persisted_learner_storage',storage.local.length===0&&storage.cache.length===0&&storage.cookie==='');
   check('only_current_capability',storage.session.every(k=>k==='learning-os-session'));
   check('no_prior_context_history',storage.history<=2);check('capability_removed_from_url',!(await page.url()).includes('#'));
  }else throw Error('unknown_action');
  say({event:'checked',checks});
 }
})().catch(error=>{
 const message=String(error.message),network=message.match(/net::(ERR_[A-Z_]+)/);
 const exit=message.match(/exitCode[:=]\s*(-?\d+)/);
 const fixed=/^[a-z_]+$/.test(message)?message:network?'browser_'+network[1].toLowerCase():
  message.includes('has been closed')?'browser_target_closed'+(exit?'_exit_'+exit[1]:''):message.includes('Protocol error')?'browser_protocol_failure':
  message.includes('Timeout')?'browser_wait_timeout':'driver_failure';
 process.stdout.write(JSON.stringify({event:'failed',type:error.name,check:fixed})+'\n');process.exit(1);
});
