// Offline acceptance driver; production broker has no automation command API.
const readline=require('readline');
const assert=require('assert/strict');
const {openOwnedBrowser}=require('../../learning_os/surface/owned_browser.cjs');
(async()=>{
  const lines=readline.createInterface({input:process.stdin,terminal:false});
  const it=lines[Symbol.asyncIterator]();
  const next=async()=>{const x=await it.next();if(x.done)throw new Error('driver_eof');return x.value;};
  assert.equal(await next(),'RUN');
  const spec=JSON.parse(await next());
  const owned=await openOwnedBrowser(spec);
  const page=owned.page,origin=new URL(spec.url).origin;
  const consoleMessages=[],bodies=[];
  page.on('console',m=>consoleMessages.push(m.text()));
  page.on('pageerror',e=>consoleMessages.push(e.message));
  owned.context.on('response',r=>{if(r.url().startsWith(origin))bodies.push(r.text().catch(()=>''));});
  const ready=async()=>page.waitForFunction(()=>document.documentElement.dataset.sessionReady==='true');
  // A delivery timeout changes the status text while reconciliation still owns
  // the operation. Only the authoritative UI pending flag signals completion.
  const idle=async()=>page.waitForFunction(()=>document.documentElement.dataset.sessionReady==='true'&&
    window.learningOSNavigation&&!window.learningOSNavigation.pending());
  const headers=async()=>({'X-Learning-OS-Session':await page.evaluate(()=>sessionStorage.getItem('learning-os-session'))});
  const say=value=>process.stdout.write(JSON.stringify(value)+'\n');
  say({event:'ready'});
  let uncertainAck=false;
  while(true){
    const command=await next();
    if(command==='close'){
      await owned.close();say({event:uncertainAck?'uncertain_close':'closed'});lines.close();process.stdin.destroy();return;
    }
    const input=JSON.parse(command);
    const checks=[];
    const check=(name,value)=>{assert.ok(value,name);checks.push(name);};
    await ready();
    if(input.action==='start'){
      page.locator('#ready').click().catch(()=>{});continue;
    }
    if(input.action==='finish_input'){
      page.locator('#stop').click().catch(()=>{});continue;
    }
    if(input.action==='uncertain_ack'){
      uncertainAck=true;check('uncertain_ack_armed',true);
    }else if(input.action==='start_refused'){
      await page.locator('#ready').click();await idle();
      check('start_refused_stays_input',(await page.locator('#phase').textContent())==='Input · none');
      check('bad_evidence_not_rendered',(await page.locator('#source').textContent())==='');
      check('start_disabled_after_source_failure',await page.locator('#ready').isDisabled());
    }else if(input.action==='source_retry'){
      check('source_recovery_offered',await page.locator('#retry-source').isVisible());
      await page.locator('#retry-source').click();await idle();
      check('source_read_restored',await page.locator('#ready').isEnabled());
      check('read_did_not_start_attempt',(await page.locator('#phase').textContent())==='Input · none');
    }else if(input.action==='reading'){
      await page.waitForFunction(()=>!document.getElementById('ready').disabled);
      check('reading_phase',(await page.locator('#phase').textContent())==='Input · none');
      check('exact_verbatim',(await page.locator('#source pre').allTextContents()).join('|')==='nλ = 2d·sinθ|dhkl = a/√(h²+k²+l²)');
      const view=await page.locator('#source').textContent();
      check('single_regression_source',view.includes('regressão')&&view.includes('não é autoridade de curso')&&view.includes('Fonte única'));
      check('locators_visible',view.includes('134–146')&&view.includes('159–179'));
      check('no_answers_or_mastery_from_transcript',!['43,36','43.36','21,68','41,361','Marca como'].some(s=>view.includes(s)));
      check('attempt_not_open',await page.locator('#attempt').isHidden());
      check('parameters_visible',(await page.locator('#parameters').textContent()).includes('0,3615'));
    }else if(input.action==='popup'){
      const created=owned.context.waitForEvent('page');
      await page.evaluate(()=>window.open(location.href,'source-popup'));
      const popup=await created;
      await popup.waitForFunction(()=>document.getElementById('source').children.length>0);
      check('popup_had_source',(await popup.locator('#source pre').count())===2);
      check('two_owned_pages',owned.context.pages().length===2);
    }else if(input.action==='closed'){
      check('closed_phase',(await page.locator('#phase').textContent()).startsWith('ClosedAttempt'));
      check('no_source_nodes',(await page.locator('#source').textContent())==='');
      check('source_panel_hidden',await page.locator('#reading').isHidden());
      const response=await page.request.get(origin+'/api/session/source',{headers:await headers()});
      check('source_endpoint_refused',response.status()===403);
      const cdp=await owned.context.newCDPSession(page);
      const navigation=await cdp.send('Page.getNavigationHistory');await cdp.detach();
      // Edge may retain the new page's initial about:blank entry. Verify every
      // entry, rather than assuming Chromium history.length is always one.
      check('fresh_history',navigation.entries.length<=2&&navigation.entries.every(e=>
        e.url==='about:blank'||e.url===spec.url||e.url===origin+'/'));
      const before=page.url();await page.goBack();
      const backward=await page.content();
      check('back_has_no_reading',!backward.includes('nλ = 2d·sinθ')&&!backward.includes('dhkl = a/√'));
      if(page.url()!==before){await page.goForward();await ready();await idle();}
      const html=await page.content();
      check('no_source_cache_in_page',!html.includes('nλ = 2d·sinθ')&&!html.includes('dhkl = a/√'));
      const storage=await page.evaluate(()=>({local:{...localStorage},session:{...sessionStorage}}));
      check('no_source_storage',Object.keys(storage.local).length===0&&Object.keys(storage.session).join(',')==='learning-os-session');
      check('no_private_output',!['UNSAFE_RUNTIME_SOURCE_SENTINEL','GOLD_SENTINEL','internal_notes','verification_json'].some(s=>(html+consoleMessages.join('\n')).includes(s)));
      check('no_external_requests',owned.external()===0);
      const api=await page.request.get(origin+'/api/session/progress',{headers:await headers()});
      check('csp_no_store',api.headers()['cache-control']==='no-store'&&api.headers()['content-security-policy'].includes("default-src 'none'"));
      check('no_cors',!api.headers()['access-control-allow-origin']);
    }else if(input.action==='fill'||input.action==='save'||input.action==='submit'){
      await page.locator('#production').fill(input.data.production);
      for(const key of ['dhkl_nm','theta_deg','two_theta_deg'])await page.locator('#'+key).fill(input.data.values[key]===undefined?'':String(input.data.values[key]));
      if(input.action==='save'){
        await page.locator('#save-draft').click();await idle();
        check('draft_acknowledged',(await page.locator('#saved').textContent())==='Rascunho salvo.');
      }else if(input.action==='submit'){
        await page.locator('#submit').click();await idle();
        check('submission_completed',(await page.locator('#status').textContent())!=='Processando.');
      }else check('unsaved_marked',(await page.locator('#saved').textContent())==='Alterações não salvas.');
    }else if(input.action==='continue'){
      await page.locator('#continue').click();await idle();
      check('retry_closed',(await page.locator('#phase').textContent())==='ClosedAttempt · H2');
      check('retry_instruction',(await page.locator('#instructions').textContent()).includes('Apresente sua nova conta.'));
    }else if(input.action==='finish'){
      await page.locator('#stop').click();await idle();
      check('summary_visible',await page.locator('#summary-panel').isVisible());
      const text=await page.locator('#summary').textContent();
      check('no_conceptual_inference',text.includes('entendimento conceitual não foi avaliado'));
      check('no_mastery_claim',text.includes('Maestria não estabelecida'));
      check('no_review_dates',text.includes('nenhuma data foi criada'));
      check('mutating_controls_disabled',await page.locator('#stop').isDisabled());
      if(input.expected)check('summary_category',text.includes(input.expected));
    }else if(input.action==='reload'){
      await page.reload();await ready();await idle();
      check('reload_preserves_view',Boolean(await page.locator('#phase').textContent()));
      if(input.production!==undefined)check('saved_draft_restored',(await page.locator('#production').inputValue())===input.production);
      if(input.feedback)check('feedback_restored',(await page.locator('#status').textContent()).includes(input.feedback));
    }else if(input.action==='forge'){
      const api=await page.request.get(origin+'/api/session/progress',{headers:await headers()});const state=await api.json();
      const r=await page.request.post(origin+'/api/attempt',{headers:{...await headers(),Origin:origin,'Content-Type':'application/json','X-Learning-OS-Request':state.request_id},data:{production:'mastery = true',values:{},mastery:true}});
      const receipt=await r.json();check('forged_evidence_withheld',receipt.status==='withheld');
      await page.reload();await ready();await idle();
      check('forgery_refresh_recovered_view',(await page.locator('#phase').textContent()).startsWith('Diagnose'));
    }else if(input.action==='inspect'){
      const visible=(await page.content())+consoleMessages.join('\n')+(await Promise.all(bodies)).join('\n');
      check('all_output_channels_private',!['UNSAFE_RUNTIME_SOURCE_SENTINEL','GOLD_SENTINEL','internal_notes','verification_json'].some(s=>visible.includes(s)));
      check('no_executable_learner_markup',await page.locator('img,iframe,video,[data-reasoning],[data-stream]').count()===0);
      check('no_external_requests',owned.external()===0);
    }else throw new Error('unknown_acceptance_action');
    say({event:'checked',checks,phase:await page.locator('#phase').textContent(),status:await page.locator('#status').textContent(),
      instruction_count:await page.locator('#instructions li').count()});
  }
})().catch(error=>{const network=String(error.message).match(/net::(ERR_[A-Z_]+)/);
  const exit=String(error.message).match(/exitCode[:=]\s*(-?\d+)/);
  process.stdout.write(JSON.stringify({event:'failed',type:error.name,
  stage:['launch','context','page','navigation','render'].includes(error.browserStage)?error.browserStage:undefined,
  check:/^[a-z_]+$/.test(error.message)?error.message:network?'browser_'+network[1].toLowerCase():
    String(error.message).includes('has been closed')?'browser_target_closed'+(exit?'_exit_'+exit[1]:''):'driver_failure'})+'\n');
  process.stderr.write('session_browser_assertion_failed\n');process.exit(1);});
