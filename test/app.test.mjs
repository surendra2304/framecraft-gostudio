import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,chmod,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {durableBudget,claimOwnerLiveRun,reviewerConfig} from '../src/reviewer.mjs';
import {randomUUID} from 'node:crypto';
import {createProvider,displaySnapshot,validateAnswer,buildInput} from '../src/provider.mjs';
import {createApp,assertDeploymentProfile,OWNER_IMAGE_FIXTURE} from '../src/server.mjs';

const rid='resp-test',cid='conv-test';
function envelope({status='queued',phase='queued',sequence=0,output=[],pending=[]}={}){
 return {id:rid,status,output,error:null,usage:null,fal:{conversation_id:cid,phase,sequence_number:sequence,pending_input_ids:pending,final_artifact_ids:[]}};
}
const media={id:'art-test',type:'fal.artifact',kind:'media',media_type:'image',revision:1,files:[{role:'preview',url:'https://example.invalid/generated.png',mime_type:'image/png'}]};
const message={id:'msg-test',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Your test image is ready.',annotations:[]}]};
const question={id:'input-test',type:'fal.input_request',kind:'clarification',status:'pending',prompt:'Choose aspect ratio.',questions:[{id:'ratio',text:'Aspect ratio',multiple:false,allow_text:false,options:[{id:'wide',label:'Wide'}]}]};
function approvalEnvelope(revision=1,endpoint='fal-ai/flux/schnell'){
 const approval={id:'approve-1',type:'fal.input_request',kind:'approval',status:'pending',prompt:'Review generation',target:{item_id:'plan-1',revision},accepted_answers:['approve','reject']};
 const plan={id:'plan-1',type:'fal.block',kind:'plan',revision,fallback_text:'Review one image.',data:{steps:[{id:'step-1',endpoint_id:endpoint,model_pinned:true,requires_approval:true}]}};
 return envelope({status:'in_progress',phase:'waiting_for_input',sequence:revision,output:[{...message,content:[plan]},approval],pending:[approval.id]});
}
function wire(mode='basic'){
 let gets=0, sent=0,answered=false,cancelled=false;
 const calls=[];
 const fetchImpl=async(input,init)=>{
  const req=new Request(input,init);
  const u=new URL(req.url),method=req.method;
  assert.equal(u.origin,'https://fal.ai');
  assert(u.pathname.startsWith('/api/agent-v2/sdk/responses'));
  assert.equal(req.headers.get('authorization'),'Key fixture:never-real');
  const body=method==='POST'?await req.json().catch(()=>null):null;
  calls.push({path:u.pathname,method,body,key:req.headers.get('idempotency-key')});
  let payload=envelope();
  if(method==='POST'&&u.pathname.endsWith('/responses')){
    sent++;
    if(mode==='unknown')throw Error('Simulated lost acknowledgement');
    if(mode.startsWith('approval'))payload=approvalEnvelope(1,mode==='approval-video'?'video/forbidden':'fal-ai/flux/schnell');
    if(mode==='question')payload=envelope({status:'in_progress',phase:'waiting_for_input',sequence:1,output:[question],pending:[question.id]});
  }else if(u.pathname.endsWith('/input')){
    answered=true;payload=envelope({status:'in_progress',phase:'running',sequence:2});
  }else if(u.pathname.endsWith('/cancel')){
    cancelled=true;payload=envelope({status:'cancelled',phase:'finished',sequence:5});
  }else if(method==='GET'){
    gets++;
    if(mode.startsWith('approval')&&!answered)payload=approvalEnvelope(mode==='approval-stale'?2:1,mode==='approval-video'?'video/forbidden':'fal-ai/flux/schnell');
    else payload=cancelled?envelope({status:'cancelled',phase:'finished',sequence:5}):
      mode==='question'&&!answered?envelope({status:'in_progress',phase:'waiting_for_input',sequence:1,output:[question],pending:[question.id]}):
      gets<2?envelope({status:'in_progress',phase:'running',sequence:3}):
      envelope({status:'completed',phase:'finished',sequence:4,output:[message,media]});
  }else throw Error('Unexpected SDK request');
  return new Response(JSON.stringify(payload),{status:200,headers:{'content-type':'application/json'}});
 };
 return {provider:createProvider({key:'fixture:never-real',fetchImpl}),calls,get sent(){return sent;}};
}

test('actual pinned SDK response getters render verified artifact and text',async()=>{
 const f=wire();
 const started=await f.provider.create('Make a mug',null,'fixed-idempotency-key');
 assert.equal(started.status,'queued');
 assert.equal(f.calls[0].key,'fixed-idempotency-key');
 assert.equal(f.calls[0].body.input,'Make a mug');
 assert.equal(f.calls[0].body.fal.on_ambiguity,'ask');
 assert.equal(f.calls[0].body.fal.generation_settings_overrides.reviewBeforeGenerating,true);
 await f.provider.retrieve(rid);
 const s=displaySnapshot(await f.provider.retrieve(rid));
 assert.equal(s.status,'completed');assert.equal(s.text,'Your test image is ready.');
 assert.deepEqual(s.files,[{id:media.id,mime:'image/png',url:media.files[0].url,role:'preview'}]);
});
test('actual SDK clarification and same response answer',async()=>{
 const f=wire('question');
 const s=displaySnapshot(await f.provider.create('Ask about format',null,'key'));
 const answer=validateAnswer(s.pending[0],{kind:'answers',answers:[{question_id:'ratio',selected_option_ids:['wide']}]});
 await f.provider.answer(rid,{input_request_id:'input-test',answer},'answer-key');
 assert(f.calls.at(-1).path.endsWith('/resp-test/input'));assert.equal(f.calls.at(-1).key,'answer-key');
 assert.throws(()=>validateAnswer(s.pending[0],{kind:'answers',answers:[{question_id:'ratio',selected_option_ids:['invalid']}]}));
});
test('unsafe file URL never rendered; honest empty media',()=>{
 const r={...envelope({status:'completed',phase:'finished'}),artifacts:[{id:'a',files:[{url:'javascript:alert(1)',mime_type:'image/png'}]}]};
 assert.equal(displaySnapshot(r).files.length,0);
 assert.deepEqual(buildInput('Refine',{type:'fal.input_artifact',artifact_id:'a'}),[{role:'user',content:[{type:'input_text',text:'Refine'},{type:'fal.input_artifact',artifact_id:'a'}]}]);
});
async function serverFixture(t,mode='basic'){
 const f=wire(mode),server=createApp({provider:f.provider,allowLive:true,providerScopeVerified:true,budget:{reserve:async()=>true}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 function session(){
  let cookie='';
  return async(path,body)=>{
   const headers={Cookie:cookie,...(body?{Origin:base,'Content-Type':'application/json'}:{})};
   const r=await fetch(base+path,body?{method:'POST',headers,body:JSON.stringify(body)}:{headers});
   if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
   return {status:r.status,data:await r.json()};
  };
 }
 return {...f,session,base};
}
test('real HTTP path → actual SDK transport → snapshot → history, with explicit charge consent and dedup',async t=>{
 const f=await serverFixture(t);const req=f.session();
 assert.equal((await req('/api/state')).data.mode,'live');
 const c=(await req('/api/new',{})).data.id,clientId=randomUUID(),payload={threadId:c,clientId,prompt:'Make a mug'};
 assert.equal((await req('/api/send',payload)).status,400);
 assert.equal(f.calls.length,0);
 assert.equal((await req('/api/send',{...payload,consent:true})).status,200);
 assert.equal((await req('/api/send',{...payload,consent:true})).status,200);
 assert.equal(f.calls.filter(c=>c.method==='POST').length,1);
 await req('/api/state');
 const state=(await req('/api/state')).data;
 assert.equal(state.threads[0].turns[0].snapshot.status,'completed');
 assert.equal(state.threads[0].turns[0].snapshot.files[0].url,media.files[0].url);
 const foreign=f.session();assert.equal((await foreign('/api/state')).data.threads.length,0);
 assert.equal((await foreign('/api/send',{...payload,clientId:randomUUID(),consent:true})).status,404);
 assert.equal((await req('/api/send',{threadId:c,clientId:randomUUID(),prompt:'Refine',artifactId:'foreign',consent:true})).status,400);
 assert.equal((await req('/api/send',{threadId:c,clientId:randomUUID(),prompt:'Warm light',artifactId:'art-test',consent:true})).status,200);
 assert.equal(f.calls.at(-1).body.conversation,cid);assert.equal(f.calls.at(-1).body.input[0].content[1].artifact_id,'art-test');
});
test('actual HTTP cancellation not falsely marked completed',async t=>{
 const f=await serverFixture(t);const req=f.session();
 const c=(await req('/api/new',{})).data.id,clientId=randomUUID();
 await req('/api/send',{threadId:c,clientId,prompt:'Make a clip',consent:true});
 const r=await req('/api/cancel',{threadId:c,turnId:clientId});
 assert.equal(r.data.threads[0].turns[0].snapshot.status,'cancelled');
 assert(f.calls.at(-1).path.endsWith('/cancel'));
});
test('lost create acknowledgement is explicit unknown, no paid replay',async t=>{
 const f=await serverFixture(t,'unknown');const req=f.session();
 const c=(await req('/api/new',{})).data.id,clientId=randomUUID(),body={threadId:c,clientId,prompt:'Make an image',consent:true};
 const r=await req('/api/send',body);assert.equal(r.data.threads[0].turns[0].snapshot,null);
 assert.match(r.data.threads[0].turns[0].notice,/unknown/);
 await req('/api/send',body);
 assert.equal((await req('/api/send',{...body,clientId:randomUUID()})).status,409);
 assert.equal(f.calls.length,1);
});
test('real HTTP origin gate rejects cross-site POST',async t=>{
 const f=await serverFixture(t);
 const r=await fetch(f.base+'/api/new',{method:'POST',headers:{Origin:'https://unknown.invalid','Content-Type':'application/json'},body:'{}'});
 assert.equal(r.status,403);assert.equal(f.calls.length,0);
});

test('HTTP static UI is served with CSP and no secret',async t=>{
 const f=await serverFixture(t);
 const r=await fetch(f.base+'/');assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/script-src 'self'/);
 const html=await r.text();assert.match(html,/Framecraft/);assert.match(html,/Describe what you want/);assert(!html.includes('fixture:never-real'));
 const js=await fetch(f.base+'/app.js');assert.equal(js.status,200);assert(!((await js.text()).includes('fixture:never-real')));
});
test('approval is never implicit and only a permitted decision goes to SDK',()=>{
 const approval={id:'one',kind:'approval',allowed:['reject']};
 assert.throws(()=>validateAnswer(approval,{kind:'approval',decision:'approve'}));
 assert.deepEqual(validateAnswer(approval,{kind:'approval',decision:'reject'}),{kind:'approval',decision:'reject'});
});

test('actual SDK parses plan and approval envelope',async()=>{
 const f=wire('approval-ok');
 const result=await f.provider.create('One image',null,'approval-fixture');
 const snapshot=displaySnapshot(result);
 assert.equal(snapshot.pending[0].model,'fal-ai/flux/schnell');
});
for(const mode of ['approval-ok','approval-stale','approval-video']){
 test('HTTP approval target and model binding: '+mode,async t=>{
  const f=await serverFixture(t,mode),req=f.session();
  const threadId=(await req('/api/new',{})).data.id,turnId=randomUUID();
  const start=await req('/api/send',{threadId,clientId:turnId,prompt:'One still image',consent:true});
  const p=start.data.threads[0].turns[0].snapshot.pending[0];
  const body={threadId,turnId,inputId:p.id,approvalTarget:{...p.target,model:p.model},answer:{kind:'approval',decision:'approve'},consent:true};
  assert.equal((await req('/api/answer',{...body,approvalTarget:{...body.approvalTarget,revision:10}})).status,409);
  assert.equal((await req('/api/answer',body)).status,mode==='approval-ok'?200:mode==='approval-stale'?409:400);
  assert.equal(f.calls.filter(c=>c.path.endsWith('/input')).length,mode==='approval-ok'?1:0);
 });
}
test('HTTP video reference blocked before SDK request',async t=>{
 const f=await serverFixture(t),req=f.session(),threadId=(await req('/api/new',{})).data.id;
 assert.equal((await req('/api/send',{threadId,clientId:randomUUID(),prompt:'Make an image',referenceKind:'video',referenceUrl:'https://example.invalid/x.mp4',consent:true})).status,400);
 assert.equal(f.calls.length,0);
});
test('durable budget survives reopening and caps concurrent reservations',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'framecraft-budget-'));await chmod(dir,0o700);
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const budget=await durableBudget(dir,2);
 assert.equal((await Promise.all([budget.reserve(),budget.reserve(),budget.reserve(),budget.reserve()])).filter(Boolean).length,2);
 assert.equal(await (await durableBudget(dir,2)).reserve(),false);
});
test('reviewer authentication, HTTPS and origin gates cover every route',async t=>{
 const reviewer=reviewerConfig({origin:'https://review.example.invalid',username:'reviewer',password:'fixture-password-not-real-123',expiresAt:'2099-01-01T00:00:00Z'});
 const f=wire(),server=createApp({provider:f.provider,allowLive:true,reviewer,providerScopeVerified:true,budget:{reserve:async()=>false}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 // Node fetch forbids overriding Host in some environments, use native HTTP.
 const {request}=await import('node:http');
 const req=(path,method,headers={},body)=>new Promise((resolve,reject)=>{
  const r=request({hostname:'127.0.0.1',port:server.address().port,path,method,headers:{host:reviewer.host,...headers}},res=>{
   res.resume();res.on('end',()=>resolve({status:res.statusCode,headers:res.headers}));
  });r.on('error',reject);r.end(body);
 });
 const proxy={'x-forwarded-proto':'https'},auth={...proxy,authorization:'Basic '+Buffer.from(reviewer.username+':'+reviewer.password).toString('base64')};
 assert.equal((await req('/','GET',proxy)).status,401);
 assert.equal((await req('/api/state','GET',proxy)).status,401);
 assert.equal((await req('/','GET',{...auth,'x-forwarded-proto':'http'})).status,403);
 assert.equal((await req('/api/new','POST',{...auth,origin:'https://evil.invalid','content-type':'application/json'},'{}')).status,403);
 const state=await req('/api/state','GET',auth);assert.equal(state.status,200);assert.match(state.headers['set-cookie'][0],/Secure/);
 assert.equal(f.calls.length,0);
});

test('free review deployment never unlocks live and owner profile is explicit loopback only',()=>{
 const reviewer={};const base={demo:true,allowLive:false,providerScopeVerified:false,reviewer,mutationLimit:2};
 assert.doesNotThrow(()=>assertDeploymentProfile({...base,profile:'free-review-demo'}));
 assert.throws(()=>assertDeploymentProfile({...base,profile:'free-review-demo',allowLive:true}));
 assert.throws(()=>assertDeploymentProfile({...base,profile:'free-review-demo',reviewer:null}));
 assert.throws(()=>assertDeploymentProfile({...base,profile:'free-review-demo',demo:false}));
 assert.throws(()=>assertDeploymentProfile({demo:false,allowLive:true,providerScopeVerified:true,reviewer:null}));
 const owner={profile:'owner-live-once',demo:false,allowLive:true,providerScopeVerified:true,reviewer:null,mutationLimit:2};
 assert.doesNotThrow(()=>assertDeploymentProfile(owner));
 assert.throws(()=>assertDeploymentProfile({...owner,reviewer}));
 assert.throws(()=>assertDeploymentProfile({...owner,mutationLimit:3}));
});
test('owner live startup lease requires manual marker and survives competing/restarted process',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'framecraft-owner-'));await chmod(dir,0o700);
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await assert.rejects(claimOwnerLiveRun(dir));
 await writeFile(join(dir,'owner-approved'),'',{mode:0o600});
 const claims=await Promise.allSettled([claimOwnerLiveRun(dir),claimOwnerLiveRun(dir)]);
 assert.equal(claims.filter(x=>x.status==='fulfilled').length,1);
 await assert.rejects(claimOwnerLiveRun(dir));
});
test('hosted authenticated rate budget is shared and refills, unauthenticated requests cannot consume it',async t=>{
 const reviewer=reviewerConfig({origin:'https://review.example.invalid',username:'reviewer',password:'fixture-password-not-real-123',expiresAt:'2099-01-01T00:00:00Z'});
 let now=0;
 const f=wire(),server=createApp({provider:f.provider,allowLive:false,reviewer,reviewRateOptions:{limit:2,windowMs:60000,clock:()=>now}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const {request}=await import('node:http');
 const req=(auth=true)=>new Promise((resolve,reject)=>{
  const headers={host:reviewer.host,'x-forwarded-proto':'https',...(auth?{authorization:'Basic '+Buffer.from(reviewer.username+':'+reviewer.password).toString('base64')}:{})};
  const r=request({hostname:'127.0.0.1',port:server.address().port,path:'/api/state',headers},res=>{res.resume();res.on('end',()=>resolve({status:res.statusCode,headers:res.headers}));});
  r.on('error',reject);r.end();
 });
 assert.equal((await req(false)).status,401);
 assert.equal((await req()).status,200);assert.equal((await req()).status,200);
 const denied=await req();assert.equal(denied.status,429);assert.equal(denied.headers['retry-after'],'60');
 now=60000;assert.equal((await req()).status,200);assert.equal(f.calls.length,0);
});
test('owner fixture rejects reference and other prompts, atomically limits competing sessions and permits only one pinned approval',async t=>{
 const f=wire('approval'),dir=await mkdtemp(join(tmpdir(),'framecraft-fixture-'));await chmod(dir,0o700);t.after(()=>rm(dir,{recursive:true,force:true}));
 const server=createApp({provider:f.provider,allowLive:true,providerScopeVerified:true,budget:await durableBudget(dir,2),ownerFixture:true});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 function session(){let cookie='';return async(path,body)=>{const headers={Cookie:cookie,...(body?{Origin:base,'Content-Type':'application/json'}:{})};const res=await fetch(base+path,body?{method:'POST',headers,body:JSON.stringify(body)}:{headers});if(res.headers.get('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];return {status:res.status,data:await res.json()};};}
 const a=session(),b=session(),ca=(await a('/api/new',{})).data.id,cb=(await b('/api/new',{})).data.id;
 const payload={threadId:ca,clientId:randomUUID(),prompt:OWNER_IMAGE_FIXTURE,consent:true};
 assert.equal((await a('/api/send',{...payload,prompt:'other'})).status,400);
 assert.equal((await a('/api/send',{...payload,referenceUrl:'https://example.invalid/x.png',referenceKind:'image'})).status,400);
 const [ra,rb]=await Promise.all([a('/api/send',payload),b('/api/send',{...payload,threadId:cb,clientId:randomUUID()})]);
 assert.deepEqual([ra.status,rb.status].sort(),[200,409]);assert.equal(f.sent,1);
 const winner=ra.status===200?a:b,result=ra.status===200?ra:rb,threadId=ra.status===200?ca:cb;
 const turn=result.data.threads[0].turns[0],pending=turn.snapshot.pending[0];
 const approval={threadId,turnId:turn.id,inputId:pending.id,answer:{kind:'approval',decision:'approve'},approvalTarget:{...pending.target,model:pending.model},consent:true};
 assert.equal((await winner('/api/answer',approval)).status,200);
 assert.equal(f.calls.filter(x=>x.method==='POST').length,2);
 assert.equal((await winner('/api/answer',approval)).status,409);
});

test('actual free reviewer demo serves protected UI and clearly labeled simulated workflow',async t=>{
 const {createDemoProvider}=await import('../src/demo.mjs');
 const reviewer=reviewerConfig({origin:'https://review.example.invalid',username:'reviewer',password:'fixture-password-not-real-123',expiresAt:'2099-01-01T00:00:00Z'});
 const server=createApp({provider:createDemoProvider(),demo:true,reviewer});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const {request}=await import('node:http');let cookie='';
 const req=(path,body,authenticated=true)=>new Promise((resolve,reject)=>{
   const headers={host:reviewer.host,'x-forwarded-proto':'https',cookie,...(authenticated?{authorization:'Basic '+Buffer.from(reviewer.username+':'+reviewer.password).toString('base64')}:{}),...(body?{origin:reviewer.origin,'Content-Type':'application/json'}:{})};
   const r=request({hostname:'127.0.0.1',port:server.address().port,path,method:body?'POST':'GET',headers},res=>{
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0];
      let raw='';res.setEncoding('utf8');res.on('data',c=>raw+=c);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,raw,data:res.headers['content-type']?.startsWith('application/json')?JSON.parse(raw):null}));
   });r.on('error',reject);r.end(body?JSON.stringify(body):undefined);
 });
 assert.equal((await req('/',undefined,false)).status,401);
 assert.equal((await req('/demo-art.svg',undefined,false)).status,401);
 assert.equal((await req('/')).status,200);
 const state=await req('/api/state');assert.equal(state.data.mode,'demo');assert.match(state.headers['set-cookie'][0],/Secure/);
 const id=(await req('/api/new',{})).data.id;
 assert.equal((await req('/api/send',{threadId:id,clientId:randomUUID(),prompt:'illustrative geometry'})).status,200);
 await req('/api/state');const done=(await req('/api/state')).data.threads[0].turns[0].snapshot;
 assert.equal(done.status,'completed');assert.match(done.text,/local fixture, not an AI generation/);assert.equal(done.files[0].url,'/demo-art.svg');
 assert.equal((await req('/demo-art.svg')).status,200);
});
