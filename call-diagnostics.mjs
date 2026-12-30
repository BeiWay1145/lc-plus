// Project only known codes and scalar metadata. Never forward service messages.
const categories=new Set(['provider_rejected','safety_refusal','invalid_request','rate_limited',
 'timeout','transport','invalid_output','disabled','stale','cancelled','unknown_delivery','service_error','unknown']);
const codes=new Set(['U002','4011','INVALID_REQUEST','ACCESS_REJECTED','INVALID_API_KEY',
 'INSUFFICIENT_QUOTA','MODEL_NOT_FOUND','CONTENT_FILTER','RATE_LIMIT_EXCEEDED']);
const validHttp=n=>Number.isInteger(n)&&n>=100&&n<=599?n:null;

export async function serviceError(response){
 const status=response.status;
 let text='',usage;
 try{
   // Only inspect a bounded prefix. An unrecognized body is still an HTTP error.
   if(response.body?.getReader){
     const reader=response.body.getReader(),decoder=new TextDecoder();
     try{
       while(text.length<8192){
         const {done,value}=await reader.read();
         if(done)break;
         text+=decoder.decode(value.subarray(0,8192-text.length),{stream:true});
       }
     }finally{reader.cancel().catch(()=>{})}
   }else if(response.text)text=(await response.text()).slice(0,8192);
   else text=JSON.stringify(await response.json()).slice(0,8192);
   usage=JSON.parse(text)?.usage;
 }catch{}
 const code=text.toUpperCase();
 const safety=/\b(CONTENT_FILTER|SAFETY_REFUSAL|CONTENT_POLICY_VIOLATION)\b/.test(code);
 const rejected=/\b(ACCESS_REJECTED|U002|4011|INVALID_API_KEY|INSUFFICIENT_QUOTA)\b/.test(code);
 const upstreamCode=[...codes].find(k=>new RegExp('\\b'+k+'\\b').test(code))??null;
 const upstreamStatus=rejected&&/\b403\b/.test(code)?403:null;
 const providerCode=rejected&&/\b4011\b/.test(code)?'4011':null;
 const errorClass=safety?'safety_refusal':rejected||[401,403].includes(status)?'provider_rejected':
   status===408||status===504?'timeout':upstreamCode==='INVALID_REQUEST'||upstreamCode==='MODEL_NOT_FOUND'?'invalid_request':
   status===429?'rate_limited':status>=500?'service_error':'invalid_request';
 return Object.assign(Error('model request failed'),{status,errorClass,upstreamStatus,providerCode,upstreamCode,usage});
}

export function diagnosis(status,r,value={}){
 const httpStatus=validHttp(value.httpStatus);
 const errorClass=status==='failed'?
    (categories.has(value.errorClass)?value.errorClass:r.started===false?'transport':'unknown_delivery'):
    status==='invalid'?'invalid_request':categories.has(status)?status:null;
 const retryable=errorClass==='rate_limited'||errorClass==='transport'&&!r.started||
   errorClass==='service_error'&&[502,503].includes(httpStatus);
 return {errorClass,httpStatus,upstreamStatus:value.upstreamStatus===403?403:null,
   upstreamCode:codes.has(value.upstreamCode)?value.upstreamCode:null,
   providerCode:value.providerCode==='4011'?'4011':null,retryable};
}

export function createCallFeed(receipts){
 const listeners=new Set();
 function summary(r){
   if(!r)return null;
   const ended=r.stage==='settled';
   return {...(r.kind==='selection'?{requestsSent:r.requestsSent??0,waitMs:r.waitMs??null}:{}),ticketId:r.id,purpose:r.purpose,stage:r.stage,attempt:r.attempt??(r.sent?1:0),maxAttempts:r.maxAttempts??1,backupUsed:!!r.backupUsed,
     elapsedMs:Math.max(0,(r.endedAt??Date.now())-r.createdAt),sent:r.sent,started:r.started,everStarted:!!r.everStarted,
     outcome:ended?r.status:null,errorClass:r.errorClass??null,httpStatus:r.httpStatus??null,
     upstreamStatus:r.upstreamStatus??null,providerCode:r.providerCode??null,upstreamCode:r.upstreamCode??null,
     retryable:!!r.retryable,retryAt:r.retryAt??null,handled:!!r.handled,
     fallbackUsed:!!r.fallbackUsed,managed:r.managed};
 }
 function emit(r){
   if(!listeners.size)return;
   const event=summary(r);
   // Do not allow observers to re-enter the scheduler in the middle of a transition.
   for(const fn of listeners)queueMicrotask(()=>{
     if(!listeners.has(fn))return;
     try{Promise.resolve(fn({...event})).catch(()=>{})}catch{}
   });
 }
 function subscribeCalls(fn){
   if(typeof fn!=='function')throw TypeError('Expected a listener');
   listeners.add(fn);
   return ()=>listeners.delete(fn);
 }
 function acknowledgeCall(id){
   const r=receipts.get(id);
   if(r?.stage!=='settled')return false;
   if(!r.handled){r.handled=true;emit(r)}
   return true;
 }
 function guidanceOutcome(id,fallbackUsed,invalid){
   const r=receipts.get(id);
   if(!r?.managed||r.purpose!=='guidance'||r.stage!=='settled'||['stale','cancelled'].includes(r.status))return;
   if(invalid&&r.status==='success')r.errorClass='invalid_output';
   r.fallbackUsed=!!fallbackUsed;
   emit(r);
 }
 return {emit,guidanceOutcome,api:{subscribeCalls,acknowledgeCall,callStatus:id=>summary(receipts.get(id))}};
}
