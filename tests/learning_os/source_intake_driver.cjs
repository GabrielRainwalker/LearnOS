// Synthetic private-source UAT only. Never used by an ordinary app launch.
const assert=require('assert/strict'),readline=require('readline');
const {openOwnedBrowser}=require('../../learning_os/surface/owned_browser.cjs');
(async()=>{
 const lines=readline.createInterface({input:process.stdin,terminal:false}),it=lines[Symbol.asyncIterator]();
 const next=async()=>{const v=await it.next();if(v.done)throw Error('eof');return v.value;};
 assert.equal(await next(),'RUN');const spec=JSON.parse(await next()),owned=await openOwnedBrowser(spec),page=owned.page;
 const logs=[];page.on('console',v=>logs.push(v.text()));page.on('pageerror',v=>logs.push(v.message));
 let posts=0;page.on('request',r=>{if(r.method()==='POST')posts++;});
 const say=v=>process.stdout.write(JSON.stringify(v)+'\n');say({event:'ready'});
 for(;;){
  const raw=await next();if(raw==='close'){await owned.close();say({event:'closed'});lines.close();process.stdin.destroy();return;}
  const input=JSON.parse(raw),checks=[],check=(label,v)=>{assert.ok(v,label);checks.push(label);};
  await page.waitForFunction(()=>document.documentElement.dataset.sessionReady==='true');
  if(input.action==='derived_review'){
   check('generated_question_labeled',(await page.locator('#derived-question').textContent()).includes('não é o original'));
   check('new_parameters_present',(await page.locator('#derived-question').textContent()).includes(spec.derivedQuestionPart));
   check('original_reference_separate',(await page.locator('#derived-reference').textContent()).includes('original verbatim'));
   check('no_solution_in_review',!(await page.content()).includes('SOLUTION:'));
   check('no_original_page_button',await page.locator('#review-page,#review-solution,img').count()===0);
   await page.locator('#derived-approve').click();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('Revisão aprovada'));
   check('one_generated_approval',posts===1);
  }else if(input.action==='grounding_edit'){
   check('private_solution_not_offered',!(await page.content()).includes('PRIVATE SOLUTION'));
   check('no_automatic_independence',await page.locator('[data-pair]').count()===0);
   await page.locator('#grounding-claim').fill('d = v * t');
   for(let i=0;i<spec.annotationSpans.length;i++){
    const card=page.locator(`[data-grounding-span="${spec.annotationSpans[i]}"]`);
    await card.locator('[data-role="include"]').check();await card.locator('[data-role="anchor"]').fill(['d = v * t','2*d = 2*v*t'][i]);
    await card.locator('[data-role="modality"]').selectOption('equation');
   }
   if(input.independent){await page.locator('[data-pair] select').selectOption('independent');await page.locator('[data-pair] textarea').fill('Synthetic independent original documents reviewed.');}
   else check('unknown_is_default',await page.locator('[data-pair] select').inputValue()==='unknown');
   await page.locator('#grounding-prepare').evaluate(b=>{b.click();b.click();});
   await page.waitForFunction(()=>document.getElementById('status').textContent.includes('Comparação pendente preparada'));
   check('one_annotation_post',posts===1);
  }else if(input.action==='grounding_review'){
   check('private_solution_absent',!(await page.content()).includes('PRIVATE SOLUTION'));
   check('human_review_not_truth',(await page.content()).includes('não é verdade no mundo'));
   check('computed_support_status',(await page.locator('#grounding-assessment').textContent()).includes(input.expected));
   check('approval_requires_active_checks',await page.locator('#grounding-approve').isDisabled());
   await page.locator('#grounding-anchors-reviewed').check();await page.locator('#grounding-lineage-reviewed').check();
   await page.locator('#grounding-approve').click();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('Revisão aprovada'));
   check('one_exact_approval_post',posts===1);
  }else if(input.action==='intake'){
   check('original_readonly',await page.locator('#intake-original').getAttribute('readonly')!==null);
   check('exposure_disclosed',(await page.locator('#status').textContent()).includes('Exposição'));
   const select=async(role,text)=>{await page.locator('#intake-original').evaluate((el,text)=>{
    const start=el.value.indexOf(text);if(start<0)throw Error('selection_missing');el.focus();el.setSelectionRange(start,start+text.length);
   },text);await page.locator('#span-'+role).click();};
   await select('statement','EXERCISE: Add 3 and 8 counters.');await select('reading','READING: Addition combines groups.');
   await select('solutions','SOLUTION: 11 counters.');
   check('ranges_recorded',(await page.locator('#intake-ranges').textContent()).includes('statement'));
   await page.locator('#intake-logical').fill('synthetic-example');await page.locator('#intake-parameters').fill('3,8');
   await page.locator('#intake-translation').fill('Some 3 e 8 contadores.');
   await page.locator('#intake-prepare').evaluate(button=>{button.click();button.click();});
   await page.waitForFunction(()=>document.getElementById('status').textContent.includes('Versão pendente preparada'));
   check('one_selection_post',posts===1);check('private_text_cleared',await page.locator('#intake-original').inputValue()==='');
  }else if(input.action==='reload'){
   await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.sessionReady==='true');
   check('exposure_reconciled',(await page.locator('#status').textContent()).includes('Exposição'));
   check('refresh_has_no_post',posts===0);
  }else if(input.action==='review'){
   check('verbatim_only_statement',(await page.locator('#review-statement').textContent()).includes('EXERCISE: Add 3 and 8'));
   check('translation_separate',(await page.locator('#review-translation').textContent()).includes('não é o original'));
   check('trusted_parameters_shown',(await page.locator('#review-domain').textContent()).includes('operands'));
   check('every_public_reading_reviewed',(await page.locator('#review-readings').textContent()).includes('READING: Addition combines groups.'));
   check('no_solution_by_default',!(await page.content()).includes('SOLUTION: 11'));
   check('no_automatic_image',await page.locator('img').count()===0);
   await page.locator('#review-approve').click();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('Revisão aprovada'));
   check('one_approval_post',posts===1);
  }else throw Error('unknown_action');
  check('no_external_browser_access',owned.external()===0);check('private_console_empty',logs.length===0);
  say({event:'checked',checks});
 }
})().catch(()=>{process.stderr.write('source_intake_browser_failed\n');process.exitCode=1;});
