// Fresh browser profile, actual application HTTP, no external page requests.
const fs=require('fs');
const path=require('path');
const assert=require('assert/strict');
const {stableFrameArgs}=require('./browser_support.cjs');
const spec=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const {chromium}=require(path.join(spec.nodeModules,'playwright'));
const names=[];
const check=(name,condition)=>{assert.ok(condition,name);names.push(name);};
(async()=>{
  const browser=await chromium.launch({executablePath:spec.browser,headless:true,args:stableFrameArgs([
    '--disable-background-networking','--disable-component-update','--disable-sync',
    '--disable-domain-reliability','--disable-client-side-phishing-detection',
    '--no-first-run','--no-default-browser-check','--metrics-recording-only',
    '--password-store=basic','--use-mock-keychain'
  ])});
  try {
    const context=await browser.newContext({serviceWorkers:'block'});
    const origin=new URL(spec.url).origin;
    let deniedExternal=0;
    await context.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();deniedExternal++;return route.abort();});
    const page=await context.newPage();
    const consoleMessages=[];
    const bodies=[];
    page.on('console',m=>consoleMessages.push(m.text()));
    page.on('pageerror',e=>consoleMessages.push(e.message));
    page.on('response',r=>{if(r.url().startsWith(origin))bodies.push(r.text().catch(()=>''));});
    await page.goto(spec.url);
    await page.waitForFunction(()=>document.getElementById('target').textContent.length>0);
    const parameters=spec.fixture.public_parameters;
    check('canonical_public_parameters_visible',await page.locator('#parameters').count()===1&&
      await page.locator('#parameters').textContent()===`Cobre (${parameters.material}), estrutura ${parameters.structure}. a = ${parameters.a_nm.replace('.',',')} nm; planos (${parameters.hkl.join('')}); λ = ${parameters.wavelength_nm.replace('.',',')} nm; n = ${parameters.order}.`);
    async function fill(submission){
      await page.locator('#production').fill(submission.production);
      for(const key of ['dhkl_nm','theta_deg','two_theta_deg'])await page.locator('#'+key).fill(submission.values[key]===undefined?'':String(submission.values[key]));
      await page.locator('#submit').click();
      await page.waitForFunction(()=>document.getElementById('status').textContent!=='Processando.');
    }
    if(spec.phase==='first'){
      await fill({production:'d = pending',values:{dhkl_nm:.2087}});
      check('incomplete_initial_browser', (await page.locator('#status').textContent()).includes('incompleta'));
      check('incomplete_has_no_hint',await page.locator('#instructions li').count()===0);
      await page.reload();
      await page.waitForFunction(()=>document.getElementById('target').textContent.length>0);
      check('incomplete_feedback_after_f5',await page.locator('#status').textContent()==='Tentativa incompleta. Continue sua produção.');
      check('incomplete_refresh_unassisted',await page.locator('#phase').textContent()==='ClosedAttempt · none'&&await page.locator('#instructions li').count()===0&&!(await page.locator('#submit').isDisabled()));
      await page.goto('about:blank');
      await page.goBack();
      await page.waitForFunction(()=>document.getElementById('target').textContent.length>0);
      check('incomplete_feedback_after_back',await page.locator('#status').textContent()==='Tentativa incompleta. Continue sua produção.');
      await fill(spec.fixture.initial);
      await page.waitForFunction(()=>document.getElementById('instructions').children.length===1);
      check('ponder_hint_only',await page.locator('#instructions').textContent()===spec.hint);
      check('attempt_fields_cleared',await page.locator('#production').inputValue()===''&&await page.locator('#two_theta_deg').inputValue()==='');
      await page.reload();
      await page.waitForFunction(()=>document.getElementById('instructions').children.length===1);
      check('refresh_safe_history',await page.locator('#instructions').textContent()===spec.hint);
      await page.goto('about:blank');
      await page.goBack();
      await page.waitForFunction(()=>document.getElementById('instructions').children.length===1);
      check('back_safe_history',await page.locator('#instructions').textContent()===spec.hint);
    }else{
      check('restart_preserves_h2',(await page.locator('#phase').textContent()).includes('H2'));
      check('restart_accepted_history_only',await page.locator('#instructions').textContent()===spec.hint);
      await page.locator('#continue').click();
      await page.waitForFunction(()=>document.getElementById('instructions').children.length===2);
      check('retry_browser_instruction',(await page.locator('#instructions').textContent()).includes('Apresente sua nova conta.'));
      await fill(spec.fixture.correction);
      check('assisted_numeric_correct',(await page.locator('#status').textContent()).includes('aceita'));
      check('no_browser_mastery_claim',!(await page.locator('body').textContent()).match(/fluente|mastery|eligible/i));
      await page.reload();
      await page.waitForFunction(()=>document.getElementById('instructions').children.length===2);
      check('correction_restart_history_bounded',await page.locator('#instructions li').count()===2);
    }
    const capability=await page.evaluate(()=>sessionStorage.getItem('learning-os-session'));
    const headers={'X-Learning-OS-Session':capability};
    const response=await page.request.get(origin+'/api/session',{headers});
    check('csp_and_no_store',response.headers()['content-security-policy'].includes("default-src 'none'")&&response.headers()['cache-control']==='no-store');
    check('no_cors',!response.headers()['access-control-allow-origin']);
    check('unauthenticated_api_denied',(await page.request.get(origin+'/api/session')).status()===403);
    check('wrong_host_denied',(await page.request.get(origin+'/api/session',{headers:{...headers,Host:'offline.invalid'}})).status()===403);
    check('cross_origin_post_denied',(await page.request.post(origin+'/api/continue',{headers:{...headers,Origin:'http://offline.invalid'}})).status()===403);
    const refused=await page.request.post(origin+'/api/continue',{headers:{...headers,Origin:origin,'X-Learning-OS-Request':'SOURCE_SENTINEL'}});
    check('fixed_error_no_echo',refused.status()===400&&(await refused.text()).trim()==='{"error": "operation_refused"}');
    for(const route of ['/api/transcript','/api/reasoning','/api/tools','/source','/logs','/config.yaml','/../.env']){
      check('route_denied_'+route,(await page.request.get(origin+route,{headers})).status()===404);
    }
    const storage=await page.evaluate(()=>({local:{...localStorage},session:{...sessionStorage}}));
    check('no_raw_browser_storage',Object.keys(storage.local).length===0&&Object.keys(storage.session).join(',')==='learning-os-session');
    check('no_reasoning_or_stream_elements',await page.locator('[data-reasoning],[data-stream],iframe,img,video').count()===0);
    const network=await Promise.all(bodies);
    const visible=(await page.content())+JSON.stringify(storage)+consoleMessages.join('\n')+network.join('\n');
    check('no_private_exercise_data_visible',!['0.2087','21.68','43.36','41.361','tolerance','reference','eligible','mastered','verification','slots'].some(value=>visible.includes(value)));
    check('negative_leakage_all_browser_paths',!visible.includes('UNSAFE_RUNTIME_SOURCE_SENTINEL')&&!visible.includes('GOLD_SENTINEL')&&!visible.includes('internal_notes')&&!visible.includes('verification_json'));
    check('no_external_page_requests',deniedExternal===0);
    console.log(JSON.stringify({browser_checks:names.length,checks:names,phase:spec.phase,failures:0}));
    await context.close();
  }finally{await browser.close();}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
