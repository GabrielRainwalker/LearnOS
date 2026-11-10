// Fixed offline acceptance commands; never loaded by the production launcher.
const readline=require('readline'),assert=require('assert/strict');
const {openOwnedBrowser}=require('../../learning_os/surface/owned_browser.cjs');
let opened=false,startupDiagnostic=null,diagnosticPage=null;
(async()=>{
 const lines=readline.createInterface({input:process.stdin,terminal:false});const iterator=lines[Symbol.asyncIterator]();
 const next=async()=>{const x=await iterator.next();if(x.done)throw Error('driver_eof');return x.value;};
 assert.equal(await next(),'RUN');const spec=JSON.parse(await next());startupDiagnostic=spec.startupDiagnostic;
 const owned=await openOwnedBrowser(spec);opened=true;
 const page=owned.page,origin=new URL(spec.url).origin,output=[];diagnosticPage=page;let lastPost=null,postCount=0;
 page.on('request',r=>{if(r.method()==='POST'){postCount++;lastPost={url:r.url(),headers:r.headers(),body:r.postData()};}});
 page.on('console',m=>output.push(m.text()));page.on('pageerror',e=>output.push(e.message));
 owned.context.on('response',r=>{if(r.url().startsWith(origin))output.push(r.text().catch(()=>''));});
 const say=x=>process.stdout.write(JSON.stringify(x)+'\n');say({event:'ready'});
 const idle=async()=>{await page.waitForFunction(()=>document.getElementById('status').textContent!=='Processando.');await page.waitForTimeout(75);};
 const ready=async()=>page.waitForFunction(()=>document.documentElement.dataset.sessionReady==='true');
 while(true){const command=await next();if(command==='close'){await owned.close();say({event:'closed'});lines.close();process.stdin.destroy();return;}
  const input=JSON.parse(command),checks=[];let timings=null;const check=(name,value)=>{assert.ok(value,name);checks.push(name);};await ready();
  if(input.action==='start'){page.locator('#ready').click().catch(()=>{});continue;}
  if(input.action==='review'){
   check('english_statement_visible',(await page.locator('#review-statement').textContent()).includes('Original em inglês'));
   check('translation_label',(await page.locator('#review-translation').textContent()).includes('não é o original'));
   check('no_automatic_answer_page',await page.locator('img').count()===0);
   check('no_private_solution_in_initial_dom',!(await page.content()).includes(spec.forbidden));
  }else if(input.action==='review_page'){
   await page.locator('#review-page').click();await page.waitForFunction(()=>document.querySelector('#original-page')?.naturalWidth>0);
   check('original_page_rendered',true);check('exposure_warning_visible',(await page.locator('#status').textContent()).includes('Exposição'));
  }else if(input.action==='review_solution'){
   await page.locator('#review-solution').click();await page.waitForFunction(()=>document.querySelector('#private-review pre'));
   check('deliberate_solution_view',Boolean(await page.locator('#private-review pre').textContent()));
  }else if(input.action==='approve'){
   await page.locator('#review-approve').click();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('Revisão aprovada'));
   check('private_dom_cleared',await page.locator('#private-review img,#private-review pre').count()===0);
  }else if(input.action==='reading'){
   await page.waitForFunction(()=>!document.getElementById('ready').disabled);
   check('reading_phase',(await page.locator('#phase').textContent())==='Input · none');
   check('both_languages',(await page.locator('#source pre').count())===2);
   check('page_provenance',(await page.locator('#source').textContent()).includes('página impressa 9'));
   check('public_groups_visible',(await page.locator('#parameters').textContent()).includes('5, 7, 2'));
   check('no_solution',(await page.locator('#source').textContent()).indexOf(spec.forbidden)<0);
  }else if(input.action==='popup'){
   const created=owned.context.waitForEvent('page');await page.evaluate(()=>window.open(location.href,'reading-popup'));
   const popup=await created;await popup.waitForFunction(()=>document.getElementById('source').children.length>0);
   check('source_popup_open',owned.context.pages().length===2);
  }else if(input.action==='closed'||input.action==='inspect'){
   if(input.action==='closed'){
    check('closed_phase',(await page.locator('#phase').textContent()).startsWith('ClosedAttempt'));
    check('reading_destroyed',await page.locator('#reading').isHidden()&&(await page.locator('#source').textContent())==='');
   }
   const visible=(await page.content())+output.filter(x=>typeof x==='string').join('')+(await Promise.all(output.filter(x=>typeof x!=='string'))).join('');
   check('no_private_solution_output',!visible.includes(spec.forbidden));
   check('no_model_reasoning_or_raw_output',!['UNSAFE_RUNTIME_SOURCE_SENTINEL','internal_notes','verification_json'].some(x=>visible.includes(x)));
   check('no_private_assets',await page.locator('img,iframe,object,embed,[data-reasoning]').count()===0);
   check('no_browser_errors',!output.filter(x=>typeof x==='string').length);
   check('no_external_requests',owned.external()===0);
   const storage=await page.evaluate(()=>({local:{...localStorage},session:{...sessionStorage}}));
   check('only_session_capability_in_storage',Object.keys(storage.local).length===0&&Object.keys(storage.session).join(',')==='learning-os-session');
   check('no_source_in_storage',!JSON.stringify(storage).includes(spec.forbidden));
  }else if(input.action==='latency'){
   if(input.route!=='continue'){
    await page.locator('#production').fill(input.data.production);
    await page.locator('#total_matches').fill(String(input.data.values.total_matches));
   }
   await page.evaluate(()=>performance.clearMeasures());
   const posts=postCount,started=Date.now();
   await page.locator(input.route==='continue'?'#continue':'#submit').click();
   // New diagnostic envelope: full verification + existing 45s worker + delivery.
   // Existing worker/provider/security deadlines and old checks are unchanged.
   await page.waitForFunction(()=>!document.getElementById('stop').disabled&&document.getElementById('status').textContent==='Instrução aceita.',null,{timeout:90000});
   const measures=await page.evaluate(()=>performance.getEntriesByType('measure').map(x=>({name:x.name,seconds:x.duration/1000})));
   timings={browser_seconds:(Date.now()-started)/1000,
    operation_seconds:measures.filter(x=>x.name==='learning-os-operation').at(-1)?.seconds,
    post_wait_seconds:measures.filter(x=>x.name==='learning-os-http-post').reduce((n,x)=>n+x.seconds,0),
    get_wait_seconds:measures.filter(x=>x.name==='learning-os-http-get').reduce((n,x)=>n+x.seconds,0),
    post_count:postCount-posts,get_count:measures.filter(x=>x.name==='learning-os-http-get').length};
   check('timed_single_post',timings.post_count===1);
   check('timed_authoritative_phase',(await page.locator('#phase').textContent())===(input.route==='continue'?'ClosedAttempt · H1':'Intervene · H1'));
   check('timed_controls_authorized',input.route==='continue'?!(await page.locator('#submit').isDisabled()):!(await page.locator('#continue').isDisabled()));
   check('timed_no_external_requests',owned.external()===0);
  }else if(input.action==='sync_refused'){
   const pattern=origin+'/api/attempt';let intercepted=false;
   await page.route(pattern,route=>{
    if(intercepted)return route.continue();intercepted=true;
    return route.continue({headers:{...route.request().headers(),'x-learning-os-request':'0'.repeat(48)}});
   });
   await page.locator('#production').fill(input.data.production);
   await page.locator('#total_matches').fill(String(input.data.values.total_matches??''));
   await page.locator('#submit').click();await idle();
   check('refused_post_safe_feedback',(await page.locator('#status').textContent()).includes('recusada'));
   check('refused_post_no_phase_prediction',(await page.locator('#phase').textContent())==='ClosedAttempt · none');
   check('refused_post_recovery_enabled',!(await page.locator('#submit').isDisabled()));
   await page.unroute(pattern);
  }else if(input.action==='sync_pending'){
   await page.locator('#production').fill(input.data.production);
   await page.locator('#total_matches').fill(String(input.data.values.total_matches??''));
   const before=postCount;
   await page.evaluate(()=>{document.getElementById('submit').click();document.getElementById('submit').dispatchEvent(new MouseEvent('click',{bubbles:true}));});
   await page.waitForTimeout(150);
   check('no_premature_phase',(await page.locator('#phase').textContent())==='ClosedAttempt · none');
   check('pending_controls_disabled',await page.locator('#submit').isDisabled()&&await page.locator('#stop').isDisabled());
   check('duplicate_click_no_second_post',postCount===before+1);
  }else if(input.action==='sync_wait'||input.action==='sync_reload_pending'){
   if(input.action==='sync_reload_pending'){await page.reload();await ready();}
   await page.waitForFunction(()=>!document.getElementById('stop').disabled);
   check('authoritative_h1',(await page.locator('#phase').textContent())==='Intervene · H1');
   check('accepted_not_processing',(await page.locator('#status').textContent())==='Instrução aceita.');
  }else if(input.action==='sync_replay'){
   const before=postCount,receipt=await page.evaluate(async saved=>{
    const r=await fetch(saved.url,{method:'POST',headers:saved.headers,body:saved.body});return r.json();
   },lastPost);
   check('idempotent_replay_receipt',receipt.status==='accepted');
   check('one_explicit_replay',postCount===before+1);
  }else if(input.action==='sync_submit'){
   // Exercise the actual server/Hermes path, retaining only delivery in Playwright.
   const held=[];let intercepted=false,committedAt=null;
   const pattern=origin+(input.hold==='refresh'?'/api/session/progress':input.route||'/api/attempt');
   await page.route(pattern,async route=>{
    if(intercepted)return route.continue();intercepted=true;
    const response=await route.fetch();held.push({route,response});committedAt=Date.now();
    // Intentionally no fulfill: the operation has committed, delivery is lost.
   });
   if(input.route==='/api/continue')await page.locator('#continue').click();
   else{
    await page.locator('#production').fill(input.data.production);
    await page.locator('#total_matches').fill(String(input.data.values.total_matches??''));
    await page.locator('#submit').click();
   }
   // Retain the existing 45s worker budget, plus delivery/recovery overhead.
   // Separately bound recovery AFTER commit; a slow startup cannot pass a stuck UI.
   try{await page.waitForFunction(()=>!document.getElementById('stop').disabled,{},{polling:100,timeout:55000});}
   catch(error){
    if(held.length&&(await page.locator('#status').textContent())==='Processando.')throw Error('committed_response_ui_still_processing');
    throw error;
   }
   check('automatic_recovery_without_f5',true);
   check('bounded_recovery_after_commit',committedAt!==null&&Date.now()-committedAt<7000);
   check('server_phase_rendered',(await page.locator('#phase').textContent())===(input.route==='/api/continue'?'ClosedAttempt · H1':'Intervene · H1'));
   check('accepted_feedback',(await page.locator('#status').textContent())==='Instrução aceita.');
   await page.unroute(pattern);
   for(const item of held)await item.route.fulfill({response:item.response}).catch(()=>{});
  }else if(input.action==='submit'||input.action==='save'){
   await page.locator('#production').fill(input.data.production);await page.locator('#total_matches').fill(String(input.data.values.total_matches??''));
   await page.locator(input.action==='save'?'#save-draft':'#submit').click();await idle();
   check('operation_completed',!(await page.locator('#status').textContent()).includes('indisponível'));
  }else if(input.action==='continue'){
   await page.locator('#continue').click();await idle();check('retry_h1',(await page.locator('#phase').textContent())==='ClosedAttempt · H1');
  }else if(input.action==='reload'){
   await page.reload();await ready();await idle();check('refresh_restores_state',Boolean(await page.locator('#phase').textContent()));
   if(input.production!==undefined)check('saved_draft_restored',(await page.locator('#production').inputValue())===input.production);
   if(input.feedback)check('feedback_restored',(await page.locator('#status').textContent()).includes(input.feedback));
  }else if(input.action==='finish'){
   await page.locator('#stop').click();await idle();const text=await page.locator('#summary').textContent();
   check('summary_visible',await page.locator('#summary-panel').isVisible());check('no_mastery_credit',text.includes('Não foi registrado crédito'));
   check('exposure_separate_from_h1',text.includes('separado da assistência H1'));
   check('no_conceptual_claim',text.includes('entendimento conceitual não foi avaliado'));
   check('no_review_dates',text.includes('nenhuma data foi criada'));
   if(input.expected)check('summary_category',text.includes(input.expected));
  }else if(input.action==='back'){
   await page.goBack();check('no_solution_in_history',!(await page.content()).includes(spec.forbidden));
   if(page.url()==='about:blank'){await page.goForward();await ready();}
  }else throw Error('unknown_action');
  say({event:'checked',checks,...(timings?{timings}:{})});
 }
})().catch(async e=>{
 const network=String(e.message).match(/net::ERR_[A-Z_]+/);
 const startup=String(e.message).includes('0x3F0')?'windows_token_path_failure':
  String(e.message).includes('Target page, context or browser has been closed')?'browser_closed_during_startup':null;
 // Startup precedes every model action; retain native-launch diagnostics only.
 // Never record runtime errors, source responses, arguments or page contents.
 if(!opened&&startupDiagnostic)require('fs').writeFileSync(startupDiagnostic,JSON.stringify({type:e.name,
  message:String(e.message).replace(/[0-9a-f]{48,}/gi,'[redacted_identity]').slice(0,16000)}));
 if(opened&&startupDiagnostic){
  const value=await diagnosticPage.evaluate(()=>({ready:document.documentElement.dataset.sessionReady==='true',
   stopDisabled:document.getElementById('stop').disabled,
   phase:document.getElementById('phase').textContent,
   feedback:document.getElementById('status').textContent==='Instrução aceita.'?'accepted':
    document.getElementById('status').textContent.startsWith('Resposta retida.')?'withheld':
    document.getElementById('status').textContent==='Processando.'?'pending':'other'})).catch(()=>({unavailable:true}));
  if(value.phase&&!/^(Input|ClosedAttempt|Diagnose|Intervene|Sessão encerrada) · (none|H[0-4])$/.test(value.phase))value.phase='other';
  require('fs').writeFileSync(startupDiagnostic.replace('browser-startup.json','browser-sync.json'),JSON.stringify(value));
 }
 process.stdout.write(JSON.stringify({event:'failed',type:e.name,check:/^[a-z0-9_]+$/.test(e.message)?e.message:network?network[0].replace('net::',''):startup||'driver_failure'})+'\n');
 process.stderr.write('ingestion_browser_assertion_failed\n');process.exit(1);
});
