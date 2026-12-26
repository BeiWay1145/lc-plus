const tokenFields=['prompt_tokens','completion_tokens','total_tokens'];
const callKinds=['guidance','extract','review','other'];
const finishReasons=new Set(['stop','length','tool_calls','content_filter','function_call','max_tokens']);
const receiptLimit=256;

export function refused(status){
 const result=Promise.resolve({status,stage:'queued',sent:false,usage:null});
 return {id:null,status,result,settled:result,cancel(){}};
}
export function createPool({rpm=20,concurrency=1,tpm=0,valid=()=>true,run}={}){
 const active=new Map(),recent=new Map(),usage=[],queue=[];
 let cooldown=0,wake,retryAfterSource=null;
 const blocked=refused,history=new Map();
 const receipts=new Map();
 const totals=Object.fromEntries(callKinds.map(kind=>[kind,{
   requested:0,reserved:0,sent:0,started:0,startedUnknown:0,settled:0,truncated:0,usageMissing:0,
   terminal:{success:0,no_change:0,finished:0,failed:0,rate_limited:0,timeout:0,cancelled:0,stale:0},
   usageReported:Object.fromEntries(tokenFields.map(field=>[field,0])),
   tokenTotals:Object.fromEntries(tokenFields.map(field=>[field,0]))
 }]));
 function callReceipts(){
   const now=Date.now();
   return Array.from(receipts.values(),r=>{
     const {createdAt,endedAt,...receipt}=r;
     return {...structuredClone(receipt),durationMs:Math.max(0,(endedAt??now)-createdAt)};
   });
 }
 function markSent(x,started){
   x.sent=true;
   const r=x.receipt,counts=totals[r.kind];
   Object.assign(r,{stage:'sent',status:'sent',sent:true,started});
   counts.sent++;
   if(started===null)counts.startedUnknown++;
 }
 function markStarted(x,started){
   const r=x.receipt,counts=totals[r.kind];
   if(!r.sent||r.started===started||typeof started!=='boolean')return;
   if(r.started===null)counts.startedUnknown--;
   if(r.started===true)counts.started--;
   if(started)counts.started++;
   r.started=started;
 }
 const state=x=>({status:x.ticket.status,stage:x.sent?'sent':x.cost?'reserved':'queued',sent:!!x.sent,usage:null,retryAt:null});
 function ticketState(id){
   const x=active.get(id)??queue.find(q=>q.id===id&&!q.finished);
   return structuredClone(x?state(x):history.get(id)??{status:'unknown'});
 }
 function limited(x,delay,actual,source,details){
   const ms=Number.isFinite(delay)&&delay>=0?Math.max(1000,Math.ceil(delay)):60000;
   const until=Date.now()+Math.min(2147483647,ms);
   if(until>=cooldown){
     cooldown=until;
     retryAfterSource=Number.isFinite(delay)&&delay>=0?(source==='header'?'header':'reported'):'default';
   }
   return done(x,'rate_limited',{retryAt:cooldown,retryAfterSource,usage:actual,finish_reason:details?.finish_reason,started:details?.started});
 }
 function usageOf(raw){
   const data={};
   for(const field of tokenFields){
     if(Number.isSafeInteger(raw?.[field])&&raw[field]>=0)data[field]=raw[field];
   }
   return Object.keys(data).length?data:null;
 }
 function configure(next){
   const limits=[next.rpm??rpm,next.concurrency??concurrency,next.tpm??tpm];
   if(!limits.every(Number.isSafeInteger)||limits[0]<1||limits[1]<1||limits[2]<0)throw Error('额度参数无效');
   [rpm,concurrency,tpm]=limits;
   queueMicrotask(pump);
 }
 function done(x,status,value={}){
   if(x.finished)return;
   x.finished=true;
   clearTimeout(x.timer);active.delete(x.id);x.job.signal?.removeEventListener('abort',x.abort);
   if(!x.sent&&x.cost)usage.splice(usage.indexOf(x.cost),1);
   const actualUsage=usageOf(value.usage);
   if(x.sent&&actualUsage?.total_tokens!==undefined)x.cost.tokens=actualUsage.total_tokens;
   if(!['success','no_change','finished'].includes(status))x.control.abort();
   x.ticket.status=status;
   const meta={...state(x),usage:actualUsage,retryAt:value.retryAt??null,...(value.retryAfterSource?{retryAfterSource:value.retryAfterSource}:{})};
   const r=x.receipt,counts=totals[r.kind];
   if(x.reserve)markStarted(x,value.started);
   const finishReason=finishReasons.has(value.finish_reason)?value.finish_reason:null;
   const missingUsage=tokenFields.filter(field=>!Object.hasOwn(meta.usage??{},field));
   Object.assign(r,{status,stage:'settled',usage:meta.usage,missingUsage,finishReason,endedAt:Date.now()});
   counts.settled++;
   counts.terminal[status]++;
   if(finishReason==='length'||finishReason==='max_tokens')counts.truncated++;
   if(r.sent){
     if(missingUsage.length)counts.usageMissing++;
     for(const [field,tokens] of Object.entries(meta.usage??{})){
       counts.usageReported[field]++;
       counts.tokenTotals[field]+=tokens;
     }
   }
   history.set(x.id,meta);
   if(history.size>256)history.delete(history.keys().next().value);
   const out={...structuredClone(meta),...(value.text!==undefined?{text:value.text}:{})};
   x.settle(out);
   x.resolve(out);queueMicrotask(pump);
   return out;
 }
 async function send(x){
   try{
     const value=await run(x.job,x.input,x.control.signal,()=>{
       if(!x.finished)markStarted(x,true);
     });
     if(x.finished)return;
     const detail={usage:value?.usage,finish_reason:value?.finish_reason};
     if(!valid(x.job))return done(x,'stale',detail);
     if(Date.now()>=x.job.deadlineMs)return done(x,'timeout',detail);
     const text=value?.text?.trim();
     if(value?.finish_reason&&value.finish_reason!=='stop')return done(x,'failed',detail);
     done(x,!text||text==='NONE'?'no_change':'success',{...detail,text:text==='NONE'?'':text});
   }catch(e){
     if(x.finished)return;
     if(e?.status===429){
       limited(x,e.retryAfterMs,e.usage,e.retryAfterSource);
     }else done(x,'failed',{usage:e?.usage,finish_reason:e?.finish_reason});
   }
 }
 function pump(){
   clearTimeout(wake);const now=Date.now();
   for(const [key,x] of recent)if(x.finished&&x.job.deadlineMs<=now)recent.delete(key);
   for(let i=usage.length-1;i>=0;i--)if(usage[i].at<=now-60000&&!active.has(usage[i].id))usage.splice(i,1);
   queue.sort((a,b)=>b.job.priority-a.job.priority||a.job.deadlineMs-b.job.deadlineMs);
   while(queue.length){
     const x=queue[0],j=x.job;
     if(x.finished){queue.shift();continue}
     if(!valid(j)||j.deadlineMs<=now){queue.shift();done(x,valid(j)?'timeout':'stale');continue}
     if(active.size>=concurrency)return;
     const full=usage.length>=rpm||tpm&&usage.reduce((n,u)=>n+u.tokens,0)+x.tokens>tpm;
     const retryAt=Math.max(cooldown,full?Math.min(...usage.map(u=>u.at+60000)):0);
     if(retryAt>now){
       if(retryAt>=j.deadlineMs){queue.shift();done(x,'rate_limited',{retryAt,retryAfterSource:retryAt===cooldown?retryAfterSource:'window'});continue}
       wake=setTimeout(pump,retryAt-now);return;
     }
     queue.shift();active.set(x.id,x);
     usage.push(x.cost={id:x.id,at:now,tokens:x.tokens});
     x.ticket.status=x.reserve?'reserved':'sent';
     Object.assign(x.receipt,{stage:'reserved',status:'reserved',reserved:true});
     totals[x.receipt.kind].reserved++;
     if(x.reserve)x.resolve({status:'reserved',id:x.id,expiresAt:j.deadlineMs});
     else{markSent(x,false);send(x)}
   }
 }
 function enqueue(j,input,reserve){
   if(!j?.scope||!valid(j))return blocked('stale');
   if(j.signal?.aborted)return blocked('cancelled');
   if(!j.idempotencyKey||!Number.isFinite(j.deadlineMs)||!Number.isFinite(j.priority)||
     ![j.estimatedInputTokens,j.expectedOutputTokens].every(v=>Number.isSafeInteger(v)&&v>=0))return blocked('invalid');
   if(j.deadlineMs<=Date.now())return blocked('timeout');
   const key=JSON.stringify([j.scope,j.task,j.purpose,j.idempotencyKey,reserve]),prev=recent.get(key);
   if(prev&&(!prev.finished||prev.job.deadlineMs>Date.now()))return prev.input===input&&!(reserve&&prev.finished)?prev.ticket:blocked('conflict');
   const id=crypto.randomUUID(),control=new AbortController(),tokens=j.estimatedInputTokens+j.expectedOutputTokens;
   if(tpm&&tokens>tpm)return blocked('rate_limited');
   const job={...j,scope:structuredClone(j.scope)};
   const kind=reserve?(['extract','review'].includes(j.kind)?j.kind:'other'):(j.purpose==='guidance'?'guidance':'other');
   const receipt={id,kind,stage:'queued',status:'queued',reserved:false,sent:false,started:false,
     finishReason:null,usage:null,missingUsage:[...tokenFields],createdAt:Date.now(),endedAt:null,adopted:null};
   receipts.set(id,receipt);
   if(receipts.size>receiptLimit)receipts.delete(receipts.keys().next().value);
   totals[kind].requested++;
   const x={id,job,input,reserve,control,tokens,receipt};
   x.abort=()=>done(x,'cancelled');
   const result=new Promise(resolve=>x.resolve=resolve);
   const settled=new Promise(resolve=>x.settle=resolve);
   x.ticket={id,status:'queued',result,settled,cancel:x.abort};
   x.timer=setTimeout(()=>done(x,'timeout'),Math.min(2147483647,j.deadlineMs-Date.now()));
   j.signal?.addEventListener('abort',x.abort,{once:true});
   recent.set(key,x);queue.push(x);queueMicrotask(pump);
   return x.ticket;
 }
 function report(id,phase,actual){
   const x=active.get(id);
   if(!x?.reserve||x.finished)return {status:'stale',reason:history.get(id)?.status??'unknown'};
   if(Date.now()>=x.job.deadlineMs)return done(x,'timeout');
   if(!valid(x.job))return done(x,'stale');
   if(x.sent&&phase==='rate_limited'&&actual?.httpStatus===429)return limited(x,actual.retryAfterMs,actual.usage,actual.retryAfterSource,actual);
   if(phase==='sent'&&!x.sent&&valid(x.job)&&Date.now()<x.job.deadlineMs){
     markSent(x,null);x.ticket.status='sent';x.cost.at=Date.now();return state(x);
   }
   if(phase==='cancelled'||x.sent&&['failed','finished'].includes(phase))return done(x,phase,{
     usage:actual,finish_reason:actual?.finish_reason,started:actual?.started
   });
   return {status:'invalid'};
 }
 function invalidate(){
   for(const x of [...active.values(),...queue])done(x,'stale');
   recent.clear();
 }
 return {submit:(j,input)=>enqueue(j,input,false),reserve:j=>enqueue(j,null,true),report,ticketState,invalidate,configure,
   callReceipts,callStats:()=>structuredClone(totals),
   stats:()=>({rpm,tpm,concurrency,active:active.size,queued:queue.filter(x=>!x.finished).length,cooldown,retryAfterSource:cooldown>Date.now()?retryAfterSource:null})};
}
