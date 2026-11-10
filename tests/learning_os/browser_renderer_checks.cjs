// Infrastructure regression: fresh browsers, real RAF and normal offscreen click.
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const spec=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const {chromium}=require(path.join(spec.nodeModules,'playwright'));
const {stableFrameArgs}=require('./browser_support.cjs');
const checks=[];
(async()=>{
  for(let index=0;index<3;index++){
    const browser=await chromium.launch({executablePath:spec.browser,headless:true,args:stableFrameArgs([
      '--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check'
    ])});
    try{
      const context=await browser.newContext({serviceWorkers:'block'});
      await context.route('**/*',route=>route.abort());
      const page=await context.newPage();
      await page.setContent('<div style="height:750px">Frame regression</div><button id="submit">Submit</button>');
      const frames=await page.evaluate(()=>new Promise(resolve=>{
        const timer=setTimeout(()=>resolve(false),5000);
        requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);resolve(true);}));
      }));
      assert.ok(frames,'two_animation_frames_'+index);checks.push('two_animation_frames_'+index);
      await page.evaluate(()=>document.getElementById('submit').addEventListener('click',()=>document.getElementById('submit').textContent='clicked'));
      await page.locator('#submit').click({timeout:5000});
      assert.equal(await page.locator('#submit').textContent(),'clicked','normal_offscreen_click_'+index);
      checks.push('normal_offscreen_click_'+index);
      await context.close();
    }finally{await browser.close();}
  }
  console.log(JSON.stringify({renderer_checks:checks.length,checks,failures:0}));
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
