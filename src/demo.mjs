// Explicit simulated provider. No external calls, no actual AI-generated media.
import {randomUUID} from 'node:crypto';
export function createDemoProvider() {
 const tasks=new Map();
 const createId=()=>randomUUID();
 function snapshot(t) {
  const complete=t.cancelled||t.ended;
  const pending=!complete&&t.ask&&!t.answered;
  const done=t.ended&&!t.cancelled;
  return {id:t.id,status:t.cancelled?'cancelled':done?'completed':pending?'in_progress':'in_progress',
   fal:{conversation_id:t.conversation,phase:complete?'finished':pending?'waiting_for_input':'running',sequence_number:t.sequence},
   output_text:t.cancelled?'Demo cancelled.':done?'Illustrative preview ready. This is a local fixture, not an AI generation.':pending?'Which frame format fits your idea?':'Previewing the simulated generation workflow.',
   output:[{type:'fal.operation',title:'Illustrative rendering',status:done?'completed':'running'}],
   artifacts:done?[{id:'demo-'+t.id,files:[{mime_type:'image/svg+xml',url:'/demo-art.svg',role:'preview'}]}]:[],
   pending_inputs:pending?[{id:'q-'+t.id,status:'pending',kind:'clarification',questions:[{id:'format',text:'Aspect ratio',allow_text:false,multiple:false,options:[{id:'square',label:'Square'},{id:'portrait',label:'Portrait'}]}]}]:[],error:null};
 }
 return {
 async create(input,conversation){const t={id:createId(),conversation:conversation||createId(),sequence:0,ask:typeof input==='string'&&input.includes('ask me'),answered:false,ended:false};tasks.set(t.id,t);return snapshot(t);},
 async retrieve(id){const t=tasks.get(id);if(!t)throw Error('Unknown fixture');if(!t.cancelled&&(!t.ask||t.answered)&&++t.sequence>=2)t.ended=true;return snapshot(t);},
 async answer(id){const t=tasks.get(id);t.answered=true;t.sequence=0;return snapshot(t);},
 async cancel(id){const t=tasks.get(id);t.cancelled=true;return snapshot(t);}
 };
}
