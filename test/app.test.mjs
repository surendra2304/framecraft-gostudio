import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createProvider,displaySnapshot,validateAnswer,buildInput} from '../src/provider.mjs';
import {createApp} from '../src/server.mjs';

const rid='resp-test',cid='conv-test';
function envelope({status='queued',phase='queued',sequence=0,output=[],pending=[]}={}){
 return {id:rid,status,output,error:null,usage:null,fal:{conversation_id:cid,phase,sequence_number:sequence,pending_input_ids:pending,final_artifact_ids:[]}};
}
const media={id:'art-test',type:'fal.artifact',kind:'media',media_type:'image',revision:1,files:[{role:'preview',url:'https://example.invalid/generated.png',mime_type:'image/png'}]};
const message={id:'msg-test',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Your test image is ready.',annotations:[]}]};
const question={id:'input-test',type:'fal.input_request',kind:'clarification',status:'pending',prompt:'Choose aspect ratio.',questions:[{id:'ratio',text:'Aspect ratio',multiple:false,allow_text:false,options:[{id:'wide',label:'Wide'}]}]};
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
    if(mode==='question')payload=envelope({status:'in_progress',phase:'waiting_for_input',sequence:1,output:[question],pending:[question.id]});
  }else if(u.pathname.endsWith('/input')){
    answered=true;payload=envelope({status:'in_progress',phase:'running',sequence:2});
  }else if(u.pathname.endsWith('/cancel')){
    cancelled=true;payload=envelope({status:'cancelled',phase:'finished',sequence:5});
  }else if(method==='GET'){
    gets++;
    payload=cancelled?envelope({status:'cancelled',phase:'finished',sequence:5}):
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
 const f=wire(mode),server=createApp({provider:f.provider,allowLive:true});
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
