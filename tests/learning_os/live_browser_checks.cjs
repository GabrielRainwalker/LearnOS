// Actual browser + real Hermes, refused by persistent spending state before HTTPS.
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const {stableFrameArgs}=require('./browser_support.cjs');
const spec=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const {chromium}=require(path.join(spec.nodeModules,'playwright'));
const checks=[];
const check=(name,value)=>{assert.ok(value,name);checks.push(name);};
(async()=>{
  const browser=await chromium.launch({executablePath:spec.browser,headless:true,args:stableFrameArgs(['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check'])});
  try{
    const context=await browser.newContext({serviceWorkers:'block'});
    const origin=new URL(spec.url).origin;
    let external=0;
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():(external++,route.abort()));
    const page=await context.newPage(),consoleMessages=[],responses=[];
    page.on('console',event=>consoleMessages.push(event.text()));
    page.on('pageerror',event=>consoleMessages.push(event.message));
    page.on('response',r=>{responses.push(r.text().catch(()=>''));});
    await page.goto(spec.url);
    await page.waitForFunction(()=>document.getElementById('target').textContent.length>0);
    await page.locator('#production').fill(spec.fixture.initial.production);
    for(const [key,value] of Object.entries(spec.fixture.initial.values))await page.locator('#'+key).fill(String(value));
    await page.locator('#submit').click();
    // Receipt feedback precedes refresh(false). Stop becomes enabled only after
    // the UI operation's finally block; all state/security assertions stay below.
    await page.waitForFunction(()=>document.getElementById('status').textContent.includes('Limite de gastos')&&!document.getElementById('stop').disabled);
    check('fixed_budget_feedback',await page.locator('#status').textContent()==='Limite de gastos atingido. Sua tentativa foi preservada.');
    check('no_unaccepted_instruction',await page.locator('#instructions li').count()===0);
    check('failed_attempt_still_unassisted',await page.locator('#phase').textContent()==='Diagnose · none');
    await page.reload();
    await page.waitForFunction(()=>document.getElementById('target').textContent.length>0);
    check('refresh_keeps_attempt_phase_without_new_instruction',await page.locator('#phase').textContent()==='Diagnose · none'&&await page.locator('#instructions li').count()===0);
    await page.locator('#continue').click();
    await page.waitForFunction(()=>document.getElementById('status').textContent.includes('Limite de gastos')&&!document.getElementById('stop').disabled);
    check('explicit_continue_still_budget_refused',await page.locator('#instructions li').count()===0);
    const storage=await page.evaluate(()=>({local:{...localStorage},session:{...sessionStorage}}));
    check('no_billing_or_credentials_in_browser_storage',Object.keys(storage.local).length===0&&Object.keys(storage.session).join(',')==='learning-os-session');
    const visible=(await page.content())+consoleMessages.join('\n')+JSON.stringify(storage)+(await Promise.all(responses)).join('\n');
    check('no_private_forwarder_or_model_data_visible',!['GATE_A_SYNTHETIC','Bearer ','KIMI_API_KEY','SECRET_SENTINEL','UNSAFE_RUNTIME_SOURCE_SENTINEL','usage_json','cost_micro_usd','internal_notes'].some(value=>visible.includes(value)));
    check('no_external_browser_requests',external===0);
    console.log(JSON.stringify({browser_checks:checks.length,checks,browser_failures:0}));
    await context.close();
  }finally{await browser.close();}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
