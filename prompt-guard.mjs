// ST 1.20.1 exposes no request identity at CHAT_COMPLETION_PROMPT_READY.
// Discard the whole overlapping assembly window rather than assign events by timing.
export function createPromptGuard(identity){
 let depth=0,type,token,ready=false,blocked=false;
 const clear=()=>{depth=0;type=null;token=null;ready=false;blocked=false};
 function start(next){
   if(depth===0)clear();
   if(++depth>1)blocked=true;
   type=next;
   return blocked;
 }
 function prompt(data){
   if(data?.dryRun||!depth)return;
   if(ready)blocked=true;
   ready=true;
 }
 function assembled(_data,dryRun){
   if(!dryRun&&depth>0&&--depth===0)clear();
 }
 function guardPrompt({generationId,generationType,signal}={}){
   if(blocked||depth>1)return {status:'ambiguous'};
   if(depth!==1||token||ready||type!==generationType||!['normal','regenerate','swipe'].includes(type)||
      typeof generationId!=='string'||!generationId||signal?.aborted||!identity())return {status:'stale'};
   token={id:crypto.randomUUID(),generationId,target:identity(),signal,claimed:false};
   return {status:'armed',id:token.id};
 }
 function validate(id){
   if(blocked)return 'ambiguous';
   if(!token||id!==token.id||token.signal?.aborted||token.target!==identity()||depth!==1||!ready)return 'stale';
   return token.claimed?'claimed':'armed';
 }
 function claimPrompt(id){
   const status=validate(id);
   if(status!=='armed')return {status:status==='claimed'?'stale':status};
   token.claimed=true;
   return {status:'claimed',generationId:token.generationId};
 }
 function checkPrompt(id){const status=validate(id);return status==='claimed'?{status,generationId:token.generationId}:{status}}
 return {start,prompt,assembled,clear,blocked:()=>blocked,api:{guardPrompt,claimPrompt,checkPrompt}};
}
