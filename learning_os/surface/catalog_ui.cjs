// Private review only. Its entire owned browser context is destroyed before study.
(()=>{
 const fragment=location.hash.slice(1);if(fragment)sessionStorage.setItem('learning-os-session',fragment);
 history.replaceState(null,'','/');const capability=sessionStorage.getItem('learning-os-session')||'';
 const headers=()=>({'Content-Type':'application/json','X-Learning-OS-Session':capability});
 const root=document.querySelector('body')||document.documentElement;
 // Script is located after the form; replace only UI nodes, retaining the script.
 for(const node of [...document.querySelectorAll('h1,small,p,ol,section,form,button')])if(node.parentElement===root)node.remove();
 const add=(tag,value)=>{const n=document.createElement(tag);n.textContent=value;root.append(n);return n;};
 const target=add('h1','Revisão local privada');target.id='target';
 const status=add('p','');status.id='status';
 const statement=add('pre','');statement.id='review-statement';
 const translation=add('pre','');translation.id='review-translation';
 const readings=add('section','');readings.id='review-readings';
 const locator=add('p','');const warning=add('p','');
 const parameters=add('pre','');parameters.id='review-domain';
 const page=add('button','Abrir página original com resposta');page.id='review-page';
 const solution=add('button','Abrir resolução privada');solution.id='review-solution';
 const approval=add('button','Confirmo enunciado, parâmetros e tradução; aprovar esta versão');approval.id='review-approve';
 const content=add('div','');content.id='private-review';
 let state,busy=false;
 async function refresh(){const r=await fetch('/api/session/progress',{headers:headers(),cache:'no-store'});if(!r.ok)throw Error('unavailable');state=await r.json();
  statement.textContent='Original em inglês — verbatim\n'+state.statement;
  translation.textContent=state.translation_label+'\n'+state.translation;
  readings.replaceChildren();for(const item of state.readings||[]){
   const text=document.createElement('pre');text.textContent='Leitura original selecionada — verbatim\n'+item.original;
   const where=document.createElement('p');where.textContent=`PDF ${item.locator.pdf_page}; caracteres [${item.locator.start}, ${item.locator.end}).`;
   readings.append(text,where);
  }
  locator.textContent=`PDF ${state.locator.pdf_page}; página impressa ${state.locator.printed_page}; caracteres [${state.locator.start}, ${state.locator.end}). Pacote ${state.package_hash}`;
  parameters.textContent=state.domain_review?'Parâmetros e limite do verificador confiável (confira com o original)\n'+JSON.stringify(state.domain_review,null,2):'';
  if(state.solution_available===false)solution.disabled=true;
  warning.textContent=state.warning;document.documentElement.dataset.sessionReady='true';}
 async function operate(kind,body=''){if(busy||!state)return;busy=true;for(const b of [page,solution,approval])b.disabled=true;
  try{const r=await fetch('/api/catalog/'+kind,{method:'POST',headers:{...headers(),'X-Learning-OS-Request':state.request_id},body});if(!r.ok)throw Error('refused');const data=await r.json();
   if(data.status==='review_closed'){content.replaceChildren();statement.textContent='';translation.textContent='';readings.replaceChildren();status.textContent='Revisão aprovada. Fechando o contexto privado.';return;}
   content.replaceChildren();if(data.kind==='answer_page'){const img=document.createElement('img');img.id='original-page';img.alt='Página original contém resposta';img.style.maxWidth='100%';img.src='data:image/png;base64,'+data.value;content.append(img);}
   else{const pre=document.createElement('pre');pre.textContent=data.value;content.append(pre);}
   status.textContent='Exposição à resposta registrada. Este item não gera evidência independente.';await refresh();
  }catch{status.textContent='Revisão indisponível. Nenhuma tentativa foi iniciada.';}
  finally{busy=false;for(const b of [page,solution,approval])b.disabled=false;if(state?.solution_available===false)solution.disabled=true;}}
 page.onclick=()=>operate('answer_page');solution.onclick=()=>operate('worked_solution');
 approval.onclick=()=>operate('approve',JSON.stringify({package_hash:state.package_hash,translation_reviewed:true,parameters_reviewed:true}));
 addEventListener('pagehide',()=>content.replaceChildren());refresh().catch(()=>status.textContent='Revisão indisponível.');
})();
