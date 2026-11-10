// Private attended source annotation. No generation, solution or mastery route.
(()=>{
 const fragment=location.hash.slice(1);if(fragment)sessionStorage.setItem('learning-os-session',fragment);
 history.replaceState(null,'','/');const capability=sessionStorage.getItem('learning-os-session')||'';
 const headers=()=>({'Content-Type':'application/json','X-Learning-OS-Session':capability});
 document.body.replaceChildren();const root=document.body;
 const add=(tag,text,parent=root)=>{const n=document.createElement(tag);if(text)n.textContent=text;parent.append(n);return n;};
 const status=add('p','Carregando.');status.id='status';let state,busy=false;
 const labels={supports:'Sustenta',contradicts:'Contradiz',mentions:'Menciona',instantiates:'Exemplifica',ambiguous_support:'Suporte ambíguo'};
 function field(parent,label,tag='input'){const l=add('label',label,parent),input=add(tag,'',l);return input;}
 function options(input,values){for(const [value,text] of values){const o=add('option',text,input);o.value=value;}}
 async function post(kind,body){
  if(busy)return;busy=true;
  try{
   const r=await fetch('/api/catalog/'+kind,{method:'POST',headers:{...headers(),'X-Learning-OS-Request':state.request_id},body:JSON.stringify(body)});
   if(!r.ok)throw Error('refused');const value=await r.json();
   if(!['selection_closed','review_closed'].includes(value.status))throw Error('refused');
   for(const n of document.querySelectorAll('textarea,input,button,select'))n.disabled=true;
   status.textContent=value.status==='selection_closed'?'Comparação pendente preparada. Fechando este contexto antes da revisão.':'Revisão aprovada. Fechando o contexto privado.';
   return true;
  }catch{status.textContent='Operação recusada. Não houve nova aprovação nem tentativa. Confira as âncoras e a revisão de linhagem.';busy=false;return false;}
 }
 function edit(){
  add('h1','Comparar fontes · seleção privada');
  add('p','Somente trechos públicos de materiais já aprovados do mesmo domínio. Originais, tradução e síntese são registros distintos. Não declare independência sem justificativa.');
  const claim=field(root,'Alegação normalizada (derivada, não é o original)','textarea');claim.id='grounding-claim';claim.maxLength=1000;
  const visual=field(root,'A alegação depende de figura não resolvida?');visual.type='checkbox';visual.id='grounding-visual';
  const selections=[],lineage=add('section'),previous=new Map();lineage.id='grounding-lineage';
  function pairs(){
   for(const row of lineage.querySelectorAll('[data-pair]'))previous.set(row.dataset.pair,{kind:row.querySelector('select').value,reason:row.querySelector('textarea').value});
   lineage.replaceChildren();add('h2','Linhagem entre as fontes selecionadas',lineage);
   const sources=[...new Set(selections.filter(s=>s.include.checked).map(s=>s.item.source_sha256))].sort();
   for(let i=0;i<sources.length;i++)for(let j=i+1;j<sources.length;j++){
    const row=add('div','',lineage);row.dataset.pair=sources[i]+':'+sources[j];
    add('p',sources[i]+' ↔ '+sources[j],row);
    const kind=field(row,'Relação revisada','select');options(kind,[['unknown','Não verificada'],['independent','Independente (revisão humana)'],['derivative','Cópia/derivação']]);
    const reason=field(row,'Justificativa da revisão','textarea');reason.maxLength=2000;
    const saved=previous.get(row.dataset.pair);if(saved){kind.value=saved.kind;reason.value=saved.reason;}
   }
  }
  const originals=add('section');originals.id='grounding-originals';
  for(const item of state.candidates){
   const card=add('article','',originals);card.dataset.groundingSpan=item.span_id;
   add('h2',item.source_label+' · '+item.logical_id,card);
   add('p',`Original · PDF ${item.locator.pdf_page} · caracteres [${item.locator.start}, ${item.locator.end}) · SHA-256 ${item.source_sha256}`,card);
   add('pre',item.original,card);
   const include=field(card,'Incluir este trecho');include.type='checkbox';include.dataset.role='include';include.onchange=pairs;
   const anchor=field(card,'Âncora exata contida no original','textarea');anchor.maxLength=1000;anchor.dataset.role='anchor';
   const relation=field(card,'Relação com a alegação','select');relation.dataset.role='relation';options(relation,Object.entries(labels));
   const modality=field(card,'Modalidade revisada','select');modality.dataset.role='modality';options(modality,[['prose','Prosa'],['equation','Equação'],['table','Tabela'],['example','Exemplo'],['caption','Legenda']]);
   selections.push({item,include,anchor,relation,modality});
  }
  pairs();const button=add('button','Preparar comparação pendente');button.id='grounding-prepare';
  button.onclick=async()=>{
   if(busy)return;button.disabled=true;
   const links=selections.filter(s=>s.include.checked).map(s=>({package_hash:s.item.package_hash,span_id:s.item.span_id,
    anchor:s.anchor.value,relation:s.relation.value,modality:s.modality.value}));
   const reviews=[...lineage.querySelectorAll('[data-pair]')].filter(r=>r.querySelector('select').value!=='unknown'||r.querySelector('textarea').value.trim()).map(r=>({
    sources:r.dataset.pair.split(':'),lineage:r.querySelector('select').value,reason:r.querySelector('textarea').value}));
   const ok=await post('prepare',{root_package:state.root_package,normalized_text:claim.value,requires_visual:visual.checked,links,lineage:reviews});
   if(!ok)button.disabled=false;
  };
 }
 function review(){
  add('h1','Comparação de fontes · aprovação humana');add('p',state.label);
  add('p','Versão imutável SHA-256: '+state.hash);add('pre',state.normalized_text).id='grounding-normalized';
  add('pre',JSON.stringify(state.assessment,null,2)).id='grounding-assessment';
  add('pre',JSON.stringify(state.proposal.lineage,null,2)).id='grounding-reviewed-lineage';
  for(const item of state.evidence){
   const card=add('article');add('h2',item.source_label,card);add('pre',item.original,card);
   add('p',`PDF ${item.locator.pdf_page}; caracteres [${item.locator.start}, ${item.locator.end}); fonte ${item.source_sha256}`,card);
   add('pre','Âncora: '+item.anchor,card);add('p',(labels[item.relation]||item.relation)+' · '+item.modality,card);
  }
  const anchors=field(root,'Conferi as âncoras e o sentido da alegação');anchors.type='checkbox';anchors.id='grounding-anchors-reviewed';
  const lineage=field(root,'Conferi a linhagem e as limitações; concordância não é verdade nem maestria');lineage.type='checkbox';lineage.id='grounding-lineage-reviewed';
  const approve=add('button','Aprovar exatamente esta versão');approve.id='grounding-approve';approve.disabled=true;
  const allow=()=>approve.disabled=busy||!anchors.checked||!lineage.checked;anchors.onchange=lineage.onchange=allow;
  approve.onclick=async()=>{approve.disabled=true;await post('approve',{hash:state.hash,anchors_reviewed:anchors.checked,lineage_reviewed:lineage.checked});allow();};
 }
 fetch('/api/session/progress',{headers:headers(),cache:'no-store'}).then(async r=>{
  if(!r.ok)throw Error('unavailable');state=await r.json();if(state.stage==='edit')edit();else if(state.stage==='review')review();else throw Error('stage');
  status.textContent='Revisão privada. Nenhuma tentativa ou maestria é criada aqui.';document.documentElement.dataset.sessionReady='true';
 }).catch(()=>status.textContent='Revisão indisponível. Nenhuma tentativa ou aprovação foi iniciada.');
})();
