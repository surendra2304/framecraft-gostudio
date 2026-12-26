import { createFalClient } from '@fal-ai/client';

export const IMAGE_MODELS = Object.freeze(['fal-ai/flux/schnell','fal-ai/flux/dev','google/nano-banana-2.1','openai/gpt-image-2','google/nano-banana-2.1/edit','openai/gpt-image-2/edit']);
const MODELS = new Set(IMAGE_MODELS);
export function approvalModel(r,p) {
  if (p.kind!=='approval'||typeof p.target?.item_id!=='string'||!Number.isInteger(p.target.revision)) return null;
  const blocks=(r.output??[]).filter(o=>o.type==='message').flatMap(o=>o.content??[]).filter(b=>b.type==='fal.block'&&b.kind==='plan'&&b.id===p.target.item_id);
  if(blocks.length!==1||blocks[0].revision!==p.target.revision) return null;
  const steps=blocks[0].data?.steps;
  if(!Array.isArray(steps)||steps.length!==1) return null;
  const step=steps[0];
  return step?.model_pinned===true&&step.requires_approval===true&&MODELS.has(step.endpoint_id)?step.endpoint_id:null;
}
const bounded = { timeoutMs: 30_000 };
export function createProvider({key, fetchImpl}={}) {
  if (!key) throw new Error('FAL_KEY is required for live generation.');
  const client = createFalClient({credentials:key, retry:{maxRetries:0}, ...(fetchImpl?{fetch:fetchImpl}:{})});
  const agent = client.agent;
  return {
    async create(input,conversation,idempotencyKey) {
      return agent.responses.create({
        input, ...(conversation?{conversation}:{}), fal:{on_ambiguity:'ask',generation_settings_overrides:{reviewBeforeGenerating:true,groups:{'text-to-image':{model:'fal-ai/flux/schnell'}},preferredModels:{'text-to-image':'fal-ai/flux/schnell'}}}
      },{...bounded,idempotencyKey});
    },
    async retrieve(id) {return agent.responses.retrieve(id,bounded);},
    async answer(id,input,idempotencyKey) {return agent.responses.answer(id,input,{...bounded,idempotencyKey});},
    async cancel(id) {return agent.responses.cancel(id,bounded);}
  };
}

const terminal = new Set(['completed','incomplete','failed','cancelled']);
export function isTerminal(snapshot) {return terminal.has(snapshot?.status);}
export function canFollow(snapshot) {return snapshot && isTerminal(snapshot) && snapshot.status === 'completed';}
export function safeHttps(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {return null;}
}
export function buildInput(prompt,reference) {
  const content = [{type:'input_text',text:prompt}];
  if (reference) content.push(reference);
  return reference ? [{role:'user',content}] : prompt;
}
const text = v => typeof v === 'string' ? v.slice(0,12000) : '';
export function displaySnapshot(r,{demo=false}={}) {
  if (!r || typeof r.id !== 'string' || !r.id || !['queued','in_progress','completed','incomplete','failed','cancelled'].includes(r.status))
    throw new Error('Unexpected Agent response');
  const files=[];
  for(const artifact of r.artifacts ?? []) {
    if(typeof artifact.id!=='string') continue;
    for(const file of artifact.files ?? []) {
      const mime = file.mime_type ?? '';
      const url = demo && file.url === '/demo-art.svg' ? file.url : safeHttps(file.url);
      if(url && /^image\//.test(mime)) files.push({id:artifact.id,mime,url,role:text(file.role)});
    }
  }
  const operations=(r.output??[]).filter(v=>v.type==='fal.operation').map(o=>({status:text(o.status),label:text(o.title??o.name??o.operation?.title??'Generation task'),failed:!!o.error}));
  const pending=(r.pending_inputs??[]).filter(p=>p.status==='pending').map(p=>({
    id:p.id,kind:p.kind??p.request?.kind,prompt:text(p.prompt??p.request?.prompt??p.title),
    questions:(p.questions??p.request?.questions??[]).map(q=>({id:q.id,text:text(q.text??q.label??q.prompt),multiple:q.multiple===true,allowText:q.allow_text===true,options:(q.options??[]).map(o=>({id:o.id,text:text(o.label??o.text)}))})),
    model:approvalModel(r,p),target:p.kind==='approval'&&p.target?{itemId:p.target.item_id,revision:p.target.revision}:null,demo,
    allowed:(p.accepted_answers??p.request?.accepted_answers??[]).filter(d=>d==='reject'||(d==='approve'&&(demo||approvalModel(r,p))))
  }));
  return {
    id:r.id,status:r.status,phase:r.fal?.phase??'',conversation:r.fal?.conversation_id??null,
    sequence:r.fal?.sequence_number??null,text:text(r.output_text),files,operations,pending,
    error: r.error ? 'The Agent reported an execution problem. Review any available outputs.' : null,
    needsRecovery:!!r.fal?.pending_submission
  };
}
export function validateAnswer(p,answer) {
  if(!p || !answer || typeof answer !== 'object') throw new Error('No pending request.');
  if(p.kind==='approval') {
    if(answer.kind!=='approval'||!['approve','reject'].includes(answer.decision)||!p.allowed.includes(answer.decision))
      throw new Error('Choose a permitted approval decision.');
    if(answer.decision==='approve'&&!p.model&&!p.demo)throw new Error('The requested image model is not verified.');
    return {kind:'approval',decision:answer.decision};
  }
  if(answer.kind!=='answers'||!p.questions.length||!Array.isArray(answer.answers)||answer.answers.length!==p.questions.length)
    throw new Error('Answer each question exactly once.');
  const used = new Set();
  return {kind:'answers',answers:answer.answers.map(a=>{
    const q=p.questions.find(q=>q.id===a.question_id);
    if(!q||used.has(q.id))throw new Error('Unknown or duplicate question.');
    used.add(q.id);
    const selected=a.selected_option_ids??[], free=typeof a.text==='string'?a.text.trim():'';
    if(!Array.isArray(selected)||new Set(selected).size!==selected.length||
      selected.some(id=>!q.options.some(o=>o.id===id))||(!q.multiple&&selected.length>1)||
      (free&&!q.allowText)||free.length>2000||(!selected.length&&!free))throw new Error('Select valid options or permitted text.');
    return {question_id:q.id,selected_option_ids:selected,...(free?{text:free}:{})};
  })};
}
