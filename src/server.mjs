import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID, randomBytes } from 'node:crypto';
import {createProvider,displaySnapshot,isTerminal,canFollow,safeHttps,buildInput,validateAnswer} from './provider.mjs';
import {durableBudget,claimOwnerLiveRun,reviewerAuthorized,reviewerConfig} from './reviewer.mjs';
import {createDemoProvider} from './demo.mjs';

const publicRoot=new URL('../public/',import.meta.url);
const staticFiles=new Map([['/',['index.html','text/html; charset=utf-8']],['/app.js',['app.js','text/javascript; charset=utf-8']],['/styles.css',['styles.css','text/css; charset=utf-8']],['/demo-art.svg',['demo-art.svg','image/svg+xml']]]);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const active=t=>!t.snapshot||!isTerminal(t.snapshot);
const cleanBody = async req => {
 let n=0, data=[];
 for await (const chunk of req) {n+=chunk.length;if(n>16000){throw Error('Request too large');}data.push(chunk);}
 return JSON.parse(Buffer.concat(data).toString()||'{}');
};

// Dedicated free-host profile cannot silently unlock live generation on ephemeral storage.
export const OWNER_IMAGE_FIXTURE='Generate one small square image: a simple blue geometric circle on a plain white background. One image only; do not use video, editing, tools or reference images.';
export function assertDeploymentProfile({profile,demo,allowLive,providerScopeVerified,reviewer,mutationLimit}) {
 if(profile==='owner-live-once'){
   if(demo||!allowLive||!providerScopeVerified||reviewer||mutationLimit!==2)throw Error('Owner live fixture requires loopback-only, verified provider scope and exactly two mutation slots.');
   return;
 }
 if(allowLive&&!demo)throw Error('Live generation requires explicit owner-live-once profile; hosted reviewer live mode is disabled.');
 if(profile===undefined||profile==='')return;
 if(profile!=='free-review-demo')throw Error('Unknown deployment profile.');
 if(!demo||allowLive||providerScopeVerified||!reviewer)throw Error('Free reviewer deployment requires authenticated demo mode with live generation and provider scope locked.');
}
function reviewerApiBudget({limit=120,windowMs=60000,clock=()=>performance.now()}={}) {
 if(!Number.isInteger(limit)||limit<1||limit>120||!Number.isFinite(windowMs)||windowMs<1)throw Error('Invalid reviewer API rate limit.');
 let start=clock(),used=0;
 return ()=>{
   const now=clock();
   if(now-start>=windowMs){start=now;used=0;}
   if(used>=limit)return Math.max(1,Math.ceil((windowMs-(now-start))/1000));
   used++;return 0;
 };
}
export function createApp({provider=null,demo=false,allowLive=false,budget=null,reviewer=null,providerScopeVerified=false,reviewRateOptions,ownerFixture=false}={}) {
 const sessions=new Map();
 let ownerFixtureStarted=false;
 const takeReviewerApi=reviewer?reviewerApiBudget(reviewRateOptions):null;
 const liveReady=!!(allowLive&&provider&&budget&&providerScopeVerified);
 async function reserve(res){
   if(demo)return true;
   if(!liveReady||!await budget.reserve()){fail(res,429,'Live generation is locked or the fixed review budget is exhausted.');return false;}
   return true;
 }
 const getSession=(req,res)=>{
   const key=(req.headers.cookie??'').split(';').map(c=>c.trim()).find(c=>c.startsWith('framecraft='))?.slice(11);
   if(key&&sessions.has(key))return sessions.get(key);
   if(sessions.size>=50)throw Error('Session limit reached. Restart the local server when no work is active.');
   const id=randomBytes(24).toString('hex'),s={threads:[],busy:false};
   sessions.set(id,s);
   res.setHeader('Set-Cookie','framecraft='+id+'; HttpOnly; SameSite=Strict; Path=/'+(reviewer?'; Secure':''));
   return s;
 };
 const json=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
 const fail=(res,status,message)=>json(res,status,{error:message});
 const publish=(s)=>s.threads.map(c=>({id:c.id,title:c.title,turns:c.turns.map(t=>({id:t.id,prompt:t.prompt,reference:t.reference?.label??null,snapshot:t.snapshot,notice:t.notice??null,submitting:t.submitting??false}))}));
 function update(t,r){
   const next=displaySnapshot(r,{demo});
   if(t.snapshot && t.snapshot.id!==next.id)throw Error('Response ID mismatch');
   if(t.snapshot && Number.isInteger(next.sequence)&&Number.isInteger(t.snapshot.sequence)&&next.sequence<t.snapshot.sequence)return;
   t.snapshot=next;t.notice=next.needsRecovery?'The Agent saved an answer but could not resume. No duplicate answer sent.':null;
 }
 async function mutate(s,res,work) {
   if(s.busy)return fail(res,409,'Another request is being processed.');
   s.busy=true;
   try {await work();} finally {s.busy=false;}
 }
 return http.createServer(async(req,res)=>{
  const host=req.headers.host??'';
  if(reviewer){
    if(Date.now()>=reviewer.expiresAt||host!==reviewer.host||req.headers['x-forwarded-proto']!=='https')return fail(res,403,'Reviewer access unavailable.');
    if(!reviewerAuthorized(req.headers.authorization,reviewer)){
      res.setHeader('WWW-Authenticate','Basic realm="Framecraft review", charset="UTF-8"');return fail(res,401,'Sign in to review.');
    }
  } else if(!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host))return fail(res,403,'Local access only.');
  if(req.method!=='GET'&&req.headers.origin!==(reviewer?reviewer.origin:'http://'+host))return fail(res,403,'Origin mismatch.');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https:; media-src 'self' https:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try{
   const path=new URL(req.url,'http://'+host).pathname;
   if(req.method==='GET'&&staticFiles.has(path)){
     const [filename,mime]=staticFiles.get(path);
     res.writeHead(200,{'Content-Type':mime,'Cache-Control':'no-store'});return res.end(await readFile(new URL(filename,publicRoot)));
   }
   if(!path.startsWith('/api/'))return fail(res,404,'Not found.');
   if(takeReviewerApi){const retry=takeReviewerApi();if(retry){res.setHeader('Retry-After',String(retry));return fail(res,429,'Reviewer request rate limit reached. Retry after the indicated delay.');}}
   const s=getSession(req,res);
   if(req.method==='GET'&&path==='/api/state'){
     if(provider&&!s.busy){
       const awaiting=s.threads.flatMap(c=>c.turns).filter(t=>t.snapshot&&active(t)&&t.snapshot.phase!=='waiting_for_input'&&!t.snapshot.needsRecovery&&!t.retrieving);
       for(const t of awaiting.slice(0,3)){
         t.retrieving=true;
         try {update(t,await provider.retrieve(t.snapshot.id));} catch {t.notice='Connection lost while observing. The task may still be running; reconnect without resubmitting.';} finally {t.retrieving=false;}
       }
     }
     return json(res,200,{mode:demo?'demo':liveReady?'live':'locked',threads:publish(s)});
   }
   if(req.method!=='POST')return fail(res,404,'Not found.');
   if(!req.headers['content-type']?.startsWith('application/json'))return fail(res,415,'Use JSON.');
   const b=await cleanBody(req);
   if(path==='/api/new'){
     if(s.threads.length>=20)return fail(res,429,'Local conversation limit reached.');
     s.threads.unshift({id:randomUUID(),title:'New canvas',turns:[]});
     return json(res,200,{threads:publish(s),id:s.threads[0].id});
   }
   const c=s.threads.find(c=>c.id===b.threadId);
   if(!c)return fail(res,404,'Conversation not found.');
   if(path==='/api/send'){
     if(!provider||(!demo&&!liveReady))return fail(res,503,'Live provider is locked. Use local demo mode or set a server key and explicitly enable generation.');
     if(!demo&&b.consent!==true)return fail(res,400,'Confirm possible provider charges before sending.');
     if(typeof b.prompt!=='string'||!b.prompt.trim()||b.prompt.length>2000||!uuid.test(b.clientId??''))return fail(res,400,'Prompt (1–2,000 characters) and request ID required.');
     if(c.turns.some(t=>t.id===b.clientId))return json(res,200,{threads:publish(s)});
     if(c.turns.length>=20||c.turns.some(active))return fail(res,409,'Finish or cancel the existing task first.');
     if(s.threads.some(c=>c.turns.some(active)))return fail(res,409,'Finish or cancel the active task before creating another.');
     const previous=c.turns.at(-1)?.snapshot;
     const prompt=b.prompt.trim();
     if(ownerFixture&&(prompt!==OWNER_IMAGE_FIXTURE||b.referenceUrl||b.artifactId))return fail(res,400,'Only the exact owner-approved one-image fixture is allowed.');
     let ref=null;
     if(b.referenceUrl){
       const url=safeHttps(b.referenceUrl);
       if(!url||url.length>1500)return fail(res,400,'Use a public HTTPS reference URL.');
       if(b.referenceKind!=='image')return fail(res,400,'Image references only.');
       ref={part:{type:'input_image',image_url:url},label:'Image URL'};
     }
     if(b.artifactId){
       if(ref)return fail(res,400,'Choose one reference.');
       if(!c.turns.some(t=>t.snapshot?.files?.some(f=>f.id===b.artifactId)))return fail(res,400,'Artifact does not belong to this conversation.');
       ref={part:{type:'fal.input_artifact',artifact_id:b.artifactId},label:'Previous result'};
     }
     return mutate(s,res,async()=>{
       if(ownerFixture){if(ownerFixtureStarted)return fail(res,409,'The owner fixture was already attempted; do not retry.');ownerFixtureStarted=true;}
       if(!await reserve(res))return;
       const t={id:b.clientId,prompt,reference:ref,snapshot:null,submitting:true};
       c.turns.push(t);if(c.turns.length===1)c.title=prompt.slice(0,55);
       try {update(t,await provider.create(buildInput(prompt,ref?.part),canFollow(previous)?previous.conversation:null,'framecraft-'+t.id));}
       catch {t.notice='Submission outcome is unknown. It may have been accepted. No automatic retry was sent. Close this local session only after checking the provider dashboard.';}
       finally {t.submitting=false;}
       json(res,200,{threads:publish(s)});
     });
   }
   const t=c.turns.find(t=>t.id===b.turnId);
   if(!provider||!t?.snapshot)return fail(res,404,'Task not found.');
   if(path==='/api/answer'){
     if(!demo&&b.consent!==true)return fail(res,400,'Confirm possible provider charges before continuing.');
     const p=t.snapshot.pending.find(p=>p.id===b.inputId);
     if(t.snapshot.phase!=='waiting_for_input'||t.snapshot.needsRecovery||t.answerUncertain)return fail(res,409,'Input request is not ready or its prior submission is uncertain.');
     if(!demo&&p?.kind==='approval'&&b.answer?.decision==='approve'&&(!p.target||b.approvalTarget?.itemId!==p.target?.itemId||b.approvalTarget?.revision!==p.target?.revision||b.approvalTarget?.model!==p.model))return fail(res,409,'Approval target changed. Refresh before answering.');
     let answer;
     try {answer=validateAnswer(p,b.answer);} catch(e){return fail(res,400,e.message);}
     if(ownerFixture&&(answer.kind!=='approval'||(answer.decision==='approve'&&p.model!=='fal-ai/flux/schnell')))return fail(res,409,'Owner fixture authorizes only the exact pinned Flux Schnell approval; no clarification or alternate generation.');
     if(t.retrieving)return fail(res,409,'Refresh the current task first.');
     return mutate(s,res,async()=>{
       if(!demo){
         if(!liveReady)return fail(res,503,'Live provider is locked.');
         // Refresh the same response and bind the decision to its exact latest pending target.
         try {
           const fresh=await provider.retrieve(t.snapshot.id);
           const latest=displaySnapshot(fresh);
           const current=latest.pending.find(q=>q.id===p.id);
           if(latest.id!==t.snapshot.id||!Number.isInteger(latest.sequence)||latest.phase!=='waiting_for_input'||latest.needsRecovery||!current||
             JSON.stringify(current)!==JSON.stringify(p)||latest.sequence!==t.snapshot.sequence)
             {update(t,fresh);return fail(res,409,'The pending request changed. Refresh before answering.');}
           validateAnswer(current,b.answer);
         } catch {return fail(res,409,'Unable to verify current approval. No answer sent.');}
         if(answer.kind==='approval'&&answer.decision==='approve'&&t.approved)return fail(res,409,'Only one image-generation approval per turn.');
         if(!await reserve(res))return;
         if(answer.kind==='approval'&&answer.decision==='approve')t.approved=true;
       }
       try {update(t,await provider.answer(t.snapshot.id,{input_request_id:p.id,answer},'framecraft-answer-'+randomUUID()));}
       catch {t.answerUncertain=true;t.notice='Answer outcome unknown. No duplicate answer sent; check the provider dashboard.';}
       json(res,200,{threads:publish(s)});
     });
   }
   if(path==='/api/cancel'){
     if(!active(t)||t.retrieving)return fail(res,409,'Task is settled or being refreshed.');
     return mutate(s,res,async()=>{
       try {update(t,await provider.cancel(t.snapshot.id));}
       catch {t.notice='Cancellation could not be verified. The provider may still be running.';}
       json(res,200,{threads:publish(s)});
     });
   }
   return fail(res,404,'Not found.');
  }catch(e){return fail(res,400,'Request could not be processed. Check input and retry only if no task was submitted.');}
 });
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const demo=process.argv.includes('--demo');
 const allowLive=process.env.ENABLE_LIVE_GENERATION==='1';
 const providerScopeVerified=process.env.FAL_IMAGE_SCOPE_VERIFIED==='1';
 const reviewer=process.env.REVIEWER_ORIGIN?reviewerConfig({origin:process.env.REVIEWER_ORIGIN,username:process.env.REVIEWER_USERNAME,password:process.env.REVIEWER_PASSWORD,expiresAt:process.env.REVIEWER_EXPIRES_AT}):null;
 const profile=process.env.FRAMECRAFT_DEPLOYMENT_PROFILE;
 const ownerFixture=profile==='owner-live-once';
 const mutationLimit=Number(process.env.FRAMECRAFT_MUTATION_LIMIT);
 assertDeploymentProfile({profile,demo,allowLive,providerScopeVerified,reviewer,mutationLimit});
 if(ownerFixture)await claimOwnerLiveRun(process.env.FRAMECRAFT_BUDGET_DIR);
 const budget=allowLive&&!demo&&providerScopeVerified?await durableBudget(process.env.FRAMECRAFT_BUDGET_DIR,Number(process.env.FRAMECRAFT_MUTATION_LIMIT)):null;
 const provider=demo?createDemoProvider():allowLive&&providerScopeVerified&&process.env.FAL_KEY?createProvider({key:process.env.FAL_KEY}):null;
 const server=createApp({provider,demo,allowLive,budget,reviewer,providerScopeVerified,ownerFixture});
 const port=Number(process.env.PORT??3000);
 server.listen(port,reviewer?'0.0.0.0':'127.0.0.1',()=>console.log('Framecraft running in '+(reviewer?'reviewer':'loopback')+' mode on port '+port+' ('+(demo?'SIMULATED demo':provider?'live; requests may incur charges':'live locked')+')'));
}
