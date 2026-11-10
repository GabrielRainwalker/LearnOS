// A dedicated context/process tree, never the user's normal browser profile.
const path=require('path');
const readline=require('readline');

async function openOwnedBrowser(spec){
  const url=new URL(spec.url);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.pathname!=='/'||
      !/^#[0-9a-f]{64}$/.test(url.hash)||!/^\w{64}$/.test(spec.owner))throw new Error('invalid_owner_spec');
  const {chromium}=require(path.join(spec.nodeModules,'playwright'));
  let browser,stage='launch';
  const starting=value=>{stage=value;process.stderr.write('owned_browser:startup_'+value+'\n');};
  try{
  starting('launch');
  browser=await chromium.launch({executablePath:spec.browser,headless:spec.headless===true,
    args:['--disable-gpu','--disable-background-networking','--disable-component-update','--disable-sync',
      '--disable-domain-reliability','--disable-client-side-phishing-detection','--no-first-run',
      '--no-default-browser-check','--metrics-recording-only','--password-store=basic','--use-mock-keychain']});
    starting('context');
    const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false,
      extraHTTPHeaders:{'X-Learning-OS-Owned-View':spec.owner}});
    let external=0;
    await context.route('**/*',route=>{
      if(new URL(route.request().url()).origin===url.origin)return route.continue();
      external++;return route.abort();
    });
    starting('page');const page=await context.newPage();
    starting('navigation');
    await page.goto(spec.url);
    // Ownership readiness includes completed source admission/rendering, not
    // merely an objective written before the asynchronous source GET finishes.
    starting('render');await page.waitForFunction(()=>document.documentElement.dataset.sessionReady==='true'&&
      (!document.getElementById('catalog-panel')||document.documentElement.dataset.catalogReady==='true'));
    return {browser,context,page,external:()=>external,close:async()=>{
      process.stderr.write('owned_browser:closing_context\n');await context.close();
      process.stderr.write('owned_browser:closing_browser\n');await browser.close();
    }};
  }catch(error){
    // Fixed lifecycle labels only. Cleanup cannot erase the primary failure;
    // the Python owner still denies readiness and drains the entire Job.
    error.browserStage=stage;
    process.stderr.write('owned_browser:startup_error_'+stage+'\n');
    if(browser)try{await browser.close();}catch(cleanup){
      const combined=new AggregateError([error,cleanup],'owned_browser_start_and_cleanup_failed');
      combined.browserStage=stage;throw combined;
    }
    throw error;
  }
}
exports.openOwnedBrowser=openOwnedBrowser;

async function main(){
  const lines=readline.createInterface({input:process.stdin,terminal:false});
  const iterator=lines[Symbol.asyncIterator]();
  const next=async()=>{const item=await iterator.next();if(item.done)throw new Error('owner_disconnected');return item.value;};
  if(await next()!=='RUN')throw new Error('owner_not_assigned');
  const spec=JSON.parse(await next());
  const owned=await openOwnedBrowser(spec);
  process.stdout.write(JSON.stringify({event:'ready'})+'\n');
  const disconnected=new Promise(resolve=>owned.browser.on('disconnected',()=>resolve('disconnected')));
  const command=await Promise.race([next(),disconnected]);
  process.stderr.write('owned_browser:command_received\n');
  if(command!=='close'){
    await owned.close().catch(()=>{});
    lines.close();
    process.stdin.destroy();
    process.stdout.write(JSON.stringify({event:'unexpected_close'})+'\n');
    process.exitCode=2;return;
  }
  process.stderr.write('owned_browser:closing\n');
  await owned.close();
  process.stderr.write('owned_browser:closed\n');
  process.stdout.write(JSON.stringify({event:'closed'})+'\n');
  lines.close();
  process.stdin.destroy();
}
if(require.main===module)main().catch(()=>{process.stderr.write('owned_browser_failed\n');process.exitCode=1;});
