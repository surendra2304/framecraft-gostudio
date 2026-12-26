const $=id=>document.getElementById(id), h=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el;};
let state={threads:[],mode:'locked'}, selected=null, artifactId=null, lastRender='',requesting=false,polling=false;
const terminal=new Set(['completed','incomplete','failed','cancelled']);
const active=t=>!t.snapshot||!terminal.has(t.snapshot.status);
const current=()=>state.threads.find(t=>t.id===selected);
const alertMsg=s=>$('alert').textContent=s||'';
const consent=()=>state.mode==='demo'||$('consent').checked;
async function api(path,body){
 const r=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const value=await r.json();
 if(!r.ok)throw Error(value.error||'Request failed');
 return value;
}
function render(force=false){
 const key=JSON.stringify([state,selected]);if(!force&&key===lastRender)return;lastRender=key;
 const c=current();
 $('mode').textContent=state.mode==='demo'?'SIMULATED PREVIEW':state.mode==='live'?'LIVE · FAL AGENT':'LIVE LOCKED';
 $('side-mode').textContent=state.mode==='demo'?'Local demo · no credits':'Private image workspace';
 $('consentRow').hidden=state.mode!=='live';
 $('title').textContent=c?.title??'New canvas';
 $('history').replaceChildren();
 for(const thread of state.threads){
  const b=h('button',thread.id===selected?'active':'',thread.title);
  b.onclick=()=>{selected=thread.id;clearRef();render(true);$('sidebar').classList.remove('open');};$('history').append(b);
 }
 $('intro').hidden=!!c?.turns.length;
 $('messages').replaceChildren();
 for(const t of c?.turns??[])$('messages').append(turnView(c,t));
 updateComposer();
}
function updateComposer(){
 const busy=state.threads.some(c=>c.turns.some(active));
 $('send').disabled=requesting||busy||state.mode==='locked';
 $('hint').textContent=busy?'A canvas is working. Continue after it settles.':state.mode==='locked'?'Configure a server-side fal key to create.':'Create one result at a time.';
}
function turnView(c,t){
 const wrap=h('article','turn'),user=h('div','user-msg',t.prompt+(t.reference?'\nReference: '+t.reference:''));
 const a=h('div','assistant-msg');a.append(h('div','assistant-label','✳  FRAMECRAFT AGENT'));
 const s=t.snapshot;
 if(!s){a.append(h('div','notice',t.notice||'Submitting request…'));wrap.append(user,a);return wrap;}
 if(s.text)a.append(h('div','assistant-text',s.text));
 const progress=h('div','progress');
 progress.append(h('span','',s.operations.map(o=>o.label+' · '+o.status).join('  /  ')||'Agent task'),h('strong','',s.phase==='waiting_for_input'?'YOUR INPUT':s.status.replaceAll('_',' ').toUpperCase()));
 if(!terminal.has(s.status)){
  const stop=h('button','','Cancel task');
  stop.onclick=()=>post('/api/cancel',{threadId:c.id,turnId:t.id});progress.append(stop);
 }
 a.append(progress);
 if(s.error||s.operations.some(o=>o.failed))a.append(h('div','notice',s.error||'At least one generation operation failed. Other available output may still be usable.'));
 if(t.notice)a.append(h('div','notice',t.notice));
 if(s.status==='completed'&&!s.files.length)a.append(h('div','notice','No media artifact was returned. The task completed without a verified image.'));
 if(s.files.length){
  const grid=h('div','artifact-grid');
  for(const f of s.files){const card=h('div','artifact');const m=h('img');m.alt='Agent output image';m.loading='lazy';
   m.src=f.url;m.referrerPolicy='no-referrer';m.onerror=()=>{m.replaceWith(h('p','notice','Preview unavailable. The link may have expired.'));};
   const footer=h('footer');const link=h('a','','Open output ↗');link.href=f.url;link.target='_blank';link.rel='noopener noreferrer';
   const b=h('button','','Refine');b.disabled=!terminal.has(s.status);b.onclick=()=>{artifactId=f.id;$('artifactRef').hidden=false;$('artifactRef').textContent='Using selected previous output. Remove with × Reference.';$('referenceRow').hidden=true;$('referenceUrl').value='';$('prompt').focus();};
   footer.append(link,b);card.append(m,footer);grid.append(card);
  }a.append(grid);
 }
 if(s.phase==='waiting_for_input'&&!s.needsRecovery)for(const p of s.pending)a.append(inputView(c,t,p));
 wrap.append(user,a);return wrap;
}
function inputView(c,t,p){
 const el=h('div','answer');el.append(h('strong','',p.prompt||'Agent needs your input'));
 if(p.kind==='approval'){
  el.append(h('div','notice','An approval can trigger a billable image operation. No action is approved automatically.'));
  el.append(h('div','notice',p.model?'Pinned model: '+p.model:p.demo?'Simulated model only.':'Model or target not verified; approval is blocked.'));
  for(const decision of p.allowed.filter(d=>['approve','reject'].includes(d))){let b=h('button','',decision==='approve'?'Approve requested action':'Reject requested action');
   b.onclick=()=>answer(c,t,p,{kind:'approval',decision});el.append(b);}
 }else if(p.questions.length){
  const form=h('form');const readers=[];
  for(const q of p.questions){
   const f=h('fieldset');f.append(h('legend','',q.text||'Choose an option'));const options=[];
   for(const o of q.options){const label=h('label'),input=h('input');input.type=q.multiple?'checkbox':'radio';input.name=q.id;input.value=o.id;label.append(input,document.createTextNode(' '+o.text));f.append(label);options.push(input);}
   let free=null;if(q.allowText){free=h('input');free.type='text';free.maxLength=2000;free.placeholder='Your own answer';f.append(free);}
   form.append(f);readers.push(()=>({question_id:q.id,selected_option_ids:options.filter(o=>o.checked).map(o=>o.value),...(free?.value?.trim()?{text:free.value.trim()}:{})}));
  }
  const submit=h('button','','Send answers');submit.type='submit';form.append(submit);
  form.onsubmit=e=>{e.preventDefault();answer(c,t,p,{kind:'answers',answers:readers.map(r=>r())});};el.append(form);
 }else el.append(h('div','notice','This input type is not supported in V1. Cancel the task or continue in the provider workspace.'));
 return el;
}
function answer(c,t,p,answer){
 if(!consent()){alertMsg('Check the provider cost confirmation before continuing.');return;}
 post('/api/answer',{threadId:c.id,turnId:t.id,inputId:p.id,answer,consent:true,...(p.target?{approvalTarget:{...p.target,model:p.model}}:{})}).then(()=>$('consent').checked=false);
}
async function post(path,body){
 if(requesting)return;
 requesting=true;updateComposer();alertMsg('');
 try {const value=await api(path,body);state={...state,...value};if(value.id)selected=value.id;render(true);return value;}
 catch(e){alertMsg(e.message);return null;}
 finally {requesting=false;updateComposer();}
}
async function refresh(){
 if(polling||requesting)return;polling=true;
 try{const next=await api('/api/state');state=next;selected=state.threads.some(c=>c.id===selected)?selected:state.threads[0]?.id??null;render();}
 catch{alertMsg('Connection interrupted. Reconnecting to the same task; do not send it again.');}
 finally{polling=false;}
}
function clearRef(){artifactId=null;$('referenceUrl').value='';$('artifactRef').hidden=true;$('referenceRow').hidden=true;}
$('new').onclick=async()=>{const result=await post('/api/new',{});if(result){clearRef();$('sidebar').classList.remove('open');$('prompt').focus();}};
$('menu').onclick=()=>$('sidebar').classList.toggle('open');
$('addRef').onclick=()=>{if(artifactId){clearRef();return;}$('referenceRow').hidden=!$('referenceRow').hidden;};
$('clearRef').onclick=clearRef;
for(const b of $('examples').querySelectorAll('button'))b.onclick=()=>{$('prompt').value=b.dataset.prompt;$('prompt').focus();};
$('composer').onsubmit=async e=>{
 e.preventDefault();if(!consent()){alertMsg('Check the provider cost confirmation before creating.');return;}
 const prompt=$('prompt').value.trim();if(!prompt)return;
 if(!selected){const c=await post('/api/new',{});if(!c)return;}
 const data={threadId:selected,prompt,clientId:crypto.randomUUID(),consent:true,...(artifactId?{artifactId}:$('referenceUrl').value?{referenceUrl:$('referenceUrl').value,referenceKind:$('referenceKind').value}:{})};
 const result=await post('/api/send',data);
 if(result){$('prompt').value='';$('consent').checked=false;clearRef();$('messages').lastElementChild?.scrollIntoView({behavior:'smooth',block:'nearest'});}
};
refresh();setInterval(refresh,2200);