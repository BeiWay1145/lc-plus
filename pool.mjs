import {createCallFeed,diagnosis} from './call-diagnostics.mjs';
const tokenFields=['prompt_tokens','completion_tokens','total_tokens'];
const callKinds=['selection','guidance','extract','review','other'];
const finishReasons=new Set(['stop','length','tool_calls','content_filter','function_call','max_tokens']);
const receiptLimit=256;

export function refused(status){
 const result=Promise.resolve({status,stage:'queued',sent:false,usage:null,...diagnosis(status,{started:false})});
 return {id:null,status,result,settled:result,cancel(){}};
}
export function createPool({rpm=20,concurrency=1,tpm=0,valid=()=>true,route,run}={}){
 const active=new Map(),recent=new Map(),usage=[],queue=[];
 let cooldown=0,wake,retryAfterSource=null;
 // Unknown external reservations share all limits. Managed requests have a known gateway.
 const gateways=new Map();
 function limit(origin){
   const global=gateways.get('');
   const local=origin?gateways.get(origin):{retryAt:cooldown,retryAfterSource};
   return (global?.retryAt??0)>(local?.retryAt??0)?global:local;
 }
 function advance(x,until=Date.now()){
   for(let i=x.index+1;i<x.routes.length;i++){
     if((limit(x.routes[i].origin)?.retryAt??0)>until)continue;
     x.index=i;x.extra=0;return true;
   }
   return false;
 }
 const blocked=refused,history=new Map();
 const receipts=new Map();
 const feed=createCallFeed(receipts);
 // A logical result can be stale while its external HTTP request still owns a slot.
 const following=new Map(),late=new Map();
 const totals=Object.fromEntries(callKinds.map(kind=>[kind,{
   requested:0,reserved:0,sent:0,started:0,startedUnknown:0,settled:0,truncated:0,usageMissing:0,
   terminal:{conflict:0,success:0,no_change:0,finished:0,failed:0,rate_limited:0,timeout:0,cancelled:0,stale:0},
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
   if(started===null){counts.startedUnknown++;feed.emit(r)}
 }
 function markStarted(x,started){
   const r=x.receipt,counts=totals[r.kind];
   if(!r.sent||r.started===started||typeof started!=='boolean')return;
   if(r.started===null)counts.startedUnknown--;
   if(r.started===true)counts.started--;
   if(started){
     counts.started++;r.everStarted=true;
     if(r.kind==='selection')r.requestsSent=(r.requestsSent??0)+1;
   }
   r.started=started;
   if(r.stage==='sent')feed.emit(r);
 }
 const state=x=>({status:x.ticket.status,stage:!x.finished&&x.accounted?x.receipt.stage:x.sent?'sent':x.cost?'reserved':'queued',sent:!!x.sent,usage:null,retryAt:null});
 function ticketState(id){
   const x=following.get(id)??active.get(id)??queue.find(q=>q.id===id&&!q.finished);
   return structuredClone(x&&!x.finished?state(x):history.get(id)??{status:'unknown'});
 }
 function cool(delay,source,origin=''){
   const ms=Number.isFinite(delay)&&delay>=0?Math.max(1000,Math.ceil(delay)):60000;
   const until=Date.now()+Math.min(2147483647,ms);
   const previous=gateways.get(origin);
   if(previous?.retryAt>=until)return previous;
   const result={retryAt:until,retryAfterSource:Number.isFinite(delay)&&delay>=0?(source==='header'?'header':'reported'):'default'};
   gateways.set(origin,result);
   if(until>=cooldown){
     cooldown=until;
     retryAfterSource=Number.isFinite(delay)&&delay>=0?(source==='header'?'header':'reported'):'default';
   }
   return result;
 }
 function limited(x,delay,actual,source,details){
   return done(x,'rate_limited',{...cool(delay,source,x.origin),httpStatus:429,usage:actual,finish_reason:details?.finish_reason,started:details?.started});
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
   if(!limits.every(Number.isSafeInteger)||limits[0]<1||limits[1]<1||limits[2]<0)throw Error('棰濆害鍙傛暟鏃犳晥');
   [rpm,concurrency,tpm]=limits;
   queueMicrotask(pump);
 }
 function account(x,value){
   const r=x.receipt,counts=totals[r.kind],usage=usageOf(value.usage);
   if(x.reserve)markStarted(x,value.started);
   if(usage?.total_tokens!==undefined)x.cost.tokens=usage.total_tokens;
   const finishReason=finishReasons.has(value.finish_reason)?value.finish_reason:null;
   const missingUsage=tokenFields.filter(field=>!Object.hasOwn(usage??{},field));
   Object.assign(r,{usage,missingUsage,finishReason});
   if(r.kind==='selection'){
     r.reportedUsage??={};
     for(const [key,value] of Object.entries(usage??{}))r.reportedUsage[key]=(r.reportedUsage[key]??0)+value;
     r.partialUsage=!!r.partialUsage||missingUsage.length>0;
   }
   if(finishReason==='length'||finishReason==='max_tokens')counts.truncated++;
   if(missingUsage.length)counts.usageMissing++;
   for(const [field,tokens] of Object.entries(usage??{})){
     counts.usageReported[field]++;counts.tokenTotals[field]+=tokens;
   }
 }
 function release(id){
   active.delete(id);queueMicrotask(pump);
 }
 function detach(x){
   // Keep only accounting metadata, never the source path, payload or controller.
   const {id,receipt,cost}=x,remaining=x.job.deadlineMs-Date.now();
   const record={receipt,cost,reserve:x.reserve,origin:x.origin};
   if(remaining>0){
     active.set(id,{id,finished:true});
     record.timer=setTimeout(()=>release(id),Math.min(2147483647,remaining));
   }
   late.set(id,record);
   if(late.size>receiptLimit)late.delete(late.keys().next().value);
 }
 function lateReport(id,phase,actual){
   const x=late.get(id);
   const is429=phase==='rate_limited'&&actual?.httpStatus===429;
   if(!x||(!is429&&!['finished','failed','cancelled'].includes(phase)))return {status:'stale',reason:history.get(id)?.status??'unknown'};
   late.delete(id);clearTimeout(x.timer);release(id);
   const recorded=x.reserve?null:actual?.throttle;
   const delay=is429?(recorded??cool(actual.retryAfterMs,actual.retryAfterSource,x.origin)):{};
   totals[x.receipt.kind].usageMissing--;
   account(x,{usage:is429?actual.usage:actual,started:actual?.started,finish_reason:actual?.finish_reason});
   Object.assign(x.receipt,{lateStatus:phase,...delay});
   const meta=history.get(id);
   if(meta)Object.assign(meta,{usage:x.receipt.usage,lateStatus:phase,...delay});
   return {status:'stale',accounted:true,...delay};
 }
 function done(x,status,value={}){
   if(x.finished)return;
   x.finished=true;
   clearTimeout(x.timer);active.delete(x.id);x.job.signal?.removeEventListener('abort',x.abort);
   if(!x.sent&&x.cost)usage.splice(usage.indexOf(x.cost),1);
   following.delete(x.id);
   if(x.pending)value=x.pending;
   x.pending=null;
   if(x.follow||x.receipt.kind==='selection')x.input=null;
   const r=x.receipt,counts=totals[r.kind];
   if(x.sent&&!x.accounted)account(x,value);
   if(x.follow&&x.sent&&!x.networkDone)detach(x);
   if(!['success','no_change','finished'].includes(status))x.control.abort();
   x.ticket.status=status;
   const diagnostics=diagnosis(status,r,value);
   const endedAt=Date.now();
   const meta={...state(x),...diagnostics,...(r.maxAttempts>1?{attempt:r.attempt,maxAttempts:r.maxAttempts,backupUsed:r.backupUsed}:{}),elapsedMs:Math.max(0,endedAt-r.createdAt),ticketId:x.id,usage:r.usage,retryAt:value.retryAt??null,...(value.retryAfterSource?{retryAfterSource:value.retryAfterSource}:{})};
   Object.assign(r,diagnostics,{status,stage:'settled',endedAt,retryAt:meta.retryAt});
   if(r.kind==='selection'){
     r.fallbackUsed=['failed','rate_limited','timeout'].includes(status);
     Object.assign(meta,{attempt:r.attempt,maxAttempts:r.maxAttempts,backupUsed:r.backupUsed,
       reportedUsage:r.reportedUsage??{},partialUsage:!!r.partialUsage,
       fallbackUsed:r.fallbackUsed,requestsSent:r.requestsSent??0,waitMs:r.waitMs??meta.elapsedMs});
   }
   feed.emit(r);
   counts.settled++;counts.terminal[status]++;
   history.set(x.id,meta);
   if(history.size>256)history.delete(history.keys().next().value);
   const out={...structuredClone(meta),...(status==='success'&&value.data!==undefined?{data:value.data}:value.text!==undefined?{text:value.text}:{})};
   if(status==='success'&&r.kind==='selection')out.keys=value.keys;
   if(status==='success'&&x.job.batchSources)out.sources=structuredClone(x.job.batchSources);
   x.settle(out);
   x.resolve(out);queueMicrotask(pump);
   return out;
 }
 // Requeue the same ticket. No second idempotency entry, deadline, payload or promise.
 function retry(x,e,throttle){
   const r=x.receipt;
   if(r.attempt>=r.maxAttempts||x.control.signal.aborted)return false;
   if(throttle&&e.errorClass&&e.errorClass!=='rate_limited')return false;
   const beforeSend=r.started===false&&!e?.status;
   const transient=e?.errorClass==='service_error'&&[502,503].includes(e.status);
   const malformed=r.kind==='selection'&&e?.errorClass==='invalid_output';
   if(!throttle&&!beforeSend&&!transient&&!malformed)return false;
   const now=Date.now(),end=x.job.deadlineMs;
   const wait=throttle?.retryAt??now+200*2**x.extra+Math.floor(Math.random()*100);
   const repeat=x.extra<x.routes[x.index].retries&&wait<end;
   if(!repeat&&(now>=end||!advance(x,now)))return false;
   if(repeat)x.extra++;
   account(x,{usage:e?.usage,finish_reason:e?.finish_reason});
   x.accounted=true;x.readyAt=repeat?wait:now;
   x.ticket.status='queued';
   Object.assign(r,{stage:repeat?'retrying':'switching',status:'queued',retryAt:x.readyAt,
     errorClass:throttle?'rate_limited':e?.errorClass??'transport',httpStatus:e?.status??null});
   feed.emit(r);
   queue.push(x);release(x.id);
   return true;
 }
 async function send(x){
   try{
     const value=await run(x.job,x.input,x.control.signal,()=>{
       if(!x.finished)markStarted(x,true);
     },x.index,(delay,source)=>cool(delay,source,x.origin));
     if(x.finished){
       if(x.follow)lateReport(x.id,'finished',{...value?.usage,finish_reason:value?.finish_reason});
       return;
     }
     x.networkDone=true;
     const detail={usage:value?.usage,finish_reason:value?.finish_reason,httpStatus:value?.httpStatus,
       errorClass:value?.finish_reason==='content_filter'?'safety_refusal':'invalid_output'};
     if(!x.paused&&!valid(x.job))return done(x,'stale',detail);
     if(x.receipt.kind==='selection'){
       if(Date.now()>=x.job.deadlineMs)return done(x,'timeout',detail);
       return Array.isArray(value?.keys)?done(x,'success',{...detail,keys:value.keys}):done(x,'failed',detail);
     }
     if(x.follow){
       if(Date.now()>=x.job.deadlineMs)return done(x,'timeout',detail);
       if(!value?.data)return done(x,'failed',detail);
       const output={...detail,data:value.data};
       if(x.paused){
         x.pending=output;x.ticket.status='pending';x.receipt.stage='pending';feed.emit(x.receipt);release(x.id);return;
       }
       return done(x,'success',output);
     }
     if(Date.now()>=x.job.deadlineMs)return done(x,'timeout',detail);
     const text=value?.text?.trim();
     if(value?.finish_reason&&value.finish_reason!=='stop')return done(x,'failed',detail);
     done(x,!text||text==='NONE'?'no_change':'success',{...detail,text:text==='NONE'?'':text});
   }catch(e){
     if(x.finished){
       if(!x.follow&&e?.status===429&&!e.throttle)cool(e.retryAfterMs,e.retryAfterSource,x.origin);
       if(x.follow)lateReport(x.id,e?.status===429?'rate_limited':'failed',
         {throttle:e?.throttle,httpStatus:e?.status,retryAfterMs:e?.retryAfterMs,retryAfterSource:e?.retryAfterSource,usage:e?.usage});
       return;
     }
     x.networkDone=true;
     if(!x.paused&&!valid(x.job)){
       if(e?.status===429&&!e.throttle)cool(e.retryAfterMs,e.retryAfterSource,x.origin);
       return done(x,'stale',{usage:e?.usage});
     }
     const throttle=e?.status===429?(e.throttle??cool(e.retryAfterMs,e.retryAfterSource,x.origin)):null;
     if(retry(x,e,throttle))return;
     if(throttle&&(!e.errorClass||e.errorClass==='rate_limited')){
       done(x,'rate_limited',{...throttle,httpStatus:429,usage:e.usage});
     }else done(x,'failed',{usage:e?.usage,finish_reason:e?.finish_reason,httpStatus:e?.status,
       errorClass:e?.errorClass,upstreamStatus:e?.upstreamStatus,providerCode:e?.providerCode,upstreamCode:e?.upstreamCode});
   }
 }
 function pump(){
   clearTimeout(wake);const now=Date.now();
   for(const [origin,budget] of gateways)if(budget.retryAt<=now)gateways.delete(origin);
   for(const [key,x] of recent)if(x.finished&&x.job.deadlineMs<=now)recent.delete(key);
   for(let i=usage.length-1;i>=0;i--)if(usage[i].at<=now-60000&&!active.has(usage[i].id))usage.splice(i,1);
   queue.sort((a,b)=>b.job.priority-a.job.priority||a.job.deadlineMs-b.job.deadlineMs);
   let nextWake=Infinity;
   for(let i=0;i<queue.length;){
     const x=queue[i],j=x.job;
     if(x.finished){queue.splice(i,1);continue}
     if(x.paused||x.locking){i++;continue}
     if(!valid(j)||j.deadlineMs<=now){queue.splice(i,1);done(x,valid(j)?'timeout':'stale');continue}
     if(active.size>=concurrency)break;
     const full=usage.length>=rpm||tpm&&usage.reduce((n,u)=>n+u.tokens,0)+x.tokens>tpm;
     const windowAt=full?(usage.length?Math.min(...usage.map(u=>u.at+60000)):Infinity):0;
     let gateway=limit(x.routes[x.index].origin);
     if(gateway?.retryAt>now&&windowAt<j.deadlineMs&&
       (gateway.retryAt>=j.deadlineMs||!x.routes[x.index].retries)&&advance(x,now)){
       gateway=null;x.readyAt=0;
     }
     const retryAt=Math.max(gateway?.retryAt??0,windowAt,x.readyAt??0);
     if(retryAt>now){
       if(retryAt>=j.deadlineMs){
         queue.splice(i,1);done(x,'rate_limited',{retryAt,retryAfterSource:retryAt===gateway?.retryAt?gateway.retryAfterSource:'window'});continue;
       }
       nextWake=Math.min(nextWake,retryAt);i++;continue;
     }
     queue.splice(i,1);active.set(x.id,x);
     x.origin=x.routes[x.index].origin;
     x.networkDone=false;x.accounted=false;
     if(!x.reserve){
       const r=x.receipt;
       if(r.kind==='selection'&&!r.attempt)r.waitMs=now-r.createdAt;
       r.attempt++;r.backupUsed=x.index>0;
       Object.assign(r,{errorClass:null,httpStatus:null,retryAt:null,usage:null});
     }
     usage.push(x.cost={id:x.id,at:now,tokens:x.tokens});
     x.ticket.status=x.reserve?'reserved':'sent';
     Object.assign(x.receipt,{stage:'reserved',status:'reserved',reserved:true});
     totals[x.receipt.kind].reserved++;
     if(x.reserve){feed.emit(x.receipt);x.resolve({status:'reserved',id:x.id,expiresAt:j.deadlineMs})}
     else{markSent(x,false);if(x.follow)following.set(x.id,x);send(x)}
   }
   if(Number.isFinite(nextWake))wake=setTimeout(pump,Math.max(1,nextWake-Date.now()));
 }
 function enqueue(j,input,reserve){
   if(!j?.scope||!valid(j))return blocked('stale');
   if(j.signal?.aborted)return blocked('cancelled');
   if(!j.idempotencyKey||!Number.isFinite(j.deadlineMs)||!Number.isFinite(j.priority)||
     ![j.estimatedInputTokens,j.expectedOutputTokens].every(v=>Number.isSafeInteger(v)&&v>=0))return blocked('invalid');
   if(j.deadlineMs<=Date.now())return blocked('timeout');
   const follow=j.followPath===true&&j.kind==='extract'&&j.purpose==='extract';
   const key=JSON.stringify([follow?'extract-path':j.scope,j.task,j.purpose,j.idempotencyKey,follow?null:reserve]),prev=recent.get(key);
   if(follow&&prev&&prev.reserve!==reserve&&(!prev.finished||prev.job.deadlineMs>Date.now()))return blocked('conflict');
   if(follow&&prev?.sent&&(!prev.finished||prev.job.deadlineMs>Date.now()))return blocked('conflict');
   if(prev&&(!prev.finished||prev.job.deadlineMs>Date.now()))return prev.input===input&&!(reserve&&prev.finished)?prev.ticket:blocked('conflict');
   const id=crypto.randomUUID(),control=new AbortController(),tokens=j.estimatedInputTokens+j.expectedOutputTokens;
   if(tpm&&tokens>tpm&&(reserve||j.purpose!=='selection'))return blocked('rate_limited');
   const job={...j,scope:structuredClone(j.scope)};
   const kind=!reserve&&j.purpose==='selection'?'selection':follow?'extract':reserve?(['extract','review'].includes(j.kind)?j.kind:'other'):(j.purpose==='guidance'?'guidance':'other');
   const purpose=['guidance','summary','action','extract','review'].includes(j.purpose)?j.purpose:kind;
   const receipt={id,kind,purpose,managed:!reserve,stage:'queued',status:'queued',reserved:false,sent:false,started:false,
     finishReason:null,usage:null,missingUsage:[...tokenFields],createdAt:Date.now(),endedAt:null,adopted:null};
   if(follow&&j.batchSources)receipt.batchSize=j.batchSources.length;
   receipts.set(id,receipt);
   if(receipts.size>receiptLimit)receipts.delete(receipts.keys().next().value);
   totals[kind].requested++;
   const routes=!reserve&&route?route(job):[{origin:'',retries:0}];
   if(!reserve)Object.assign(receipt,{attempt:0,maxAttempts:Math.min(kind==='selection'?j.attemptLimit:8,routes.reduce((n,c)=>n+1+c.retries,0)),backupUsed:false});
   const x={id,job,input,reserve,control,tokens,receipt,follow,routes,index:0,extra:0};
   x.abort=()=>done(x,'cancelled');
   const result=new Promise(resolve=>x.resolve=resolve);
   const settled=new Promise(resolve=>x.settle=resolve);
   x.ticket={id,status:'queued',result,settled,cancel:x.abort};
   x.timer=setTimeout(()=>done(x,'timeout'),Math.min(2147483647,j.deadlineMs-Date.now()));
   j.signal?.addEventListener('abort',x.abort,{once:true});
   recent.set(key,x);queue.push(x);feed.emit(receipt);
   if(!reserve&&route&&globalThis.window?.navigator?.locks&&globalThis.crypto?.subtle){
     x.locking=true;
     lockTicket(x).catch(()=>done(x,'cancelled'));
   }
   queueMicrotask(pump);
   return x.ticket;
 }
 // Hold a single same-origin lock across backoff and failover. Never publish raw IDs.
 async function lockTicket(x){
   const {scope,task,purpose,idempotencyKey,batchSources}=x.job;
   const identity=JSON.stringify([scope.worldId,scope.lineageId,scope.instanceId,scope.branchId,
     purpose,task,batchSources??idempotencyKey]);
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
   if(x.finished)return;
   const name='lcplus:call:'+Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
   await navigator.locks.request(name,{ifAvailable:true},async lock=>{
     if(x.finished)return;
     if(!lock){done(x,'conflict');return}
     x.locking=false;queueMicrotask(pump);
     await x.ticket.settled;
   });
 }
 function report(id,phase,actual){
   const x=active.get(id);
   if(!x?.reserve||x.finished){
     if(late.get(id)?.reserve===false)return {status:'stale'};
     return lateReport(id,phase,actual);
   }
   if(Date.now()>=x.job.deadlineMs||(!x.paused&&!valid(x.job))){
     const end=done(x,Date.now()>=x.job.deadlineMs?'timeout':'stale');
     return x.follow&&x.sent?lateReport(id,phase,actual):end;
   }
   if(x.sent&&phase==='rate_limited'&&actual?.httpStatus===429){
     x.networkDone=true;
     return limited(x,actual.retryAfterMs,actual.usage,actual.retryAfterSource,actual);
   }
   if(phase==='sent'&&!x.sent){
     markSent(x,null);x.ticket.status='sent';x.cost.at=Date.now();
     if(x.follow)following.set(id,x);
     return state(x);
   }
   if(phase==='cancelled'||x.sent&&['failed','finished'].includes(phase)){
     x.networkDone=true;
     const data={usage:usageOf(actual),finish_reason:actual?.finish_reason,started:actual?.started};
     if(x.paused&&phase==='finished'){
       x.pending=data;x.ticket.status='pending';x.receipt.stage='pending';feed.emit(x.receipt);release(id);
       return state(x);
     }
     return done(x,phase,data);
   }
   return {status:'invalid'};
 }
 function revoke(id){
   for(const x of new Set([...active.values(),...following.values(),...queue])){
     if(!x.finished&&x.job.grantId===id)done(x,'stale');
   }
   for(const [k,x] of recent)if(x.job.grantId===id&&(!x.follow||!x.sent))recent.delete(k);
 }
 function invalidate(mode){
   for(const x of new Set([...active.values(),...following.values(),...queue])){
     if(x.finished)continue;
     if(x.follow&&x.sent&&mode==='pause'){x.paused=true;continue}
     if(x.follow&&mode==='unrelated')continue;
     done(x,'stale');
   }
   for(const [k,x] of recent)if(!x.follow||x.finished&&!x.sent)recent.delete(k);
 }
 function resume(scope){
   for(const x of following.values()){
     if(!x.paused)continue;
     x.job.scope=structuredClone(scope);x.paused=false;
     if(Date.now()>=x.job.deadlineMs)done(x,'timeout');
     else if(!valid(x.job))done(x,'stale');
     else if(x.pending)done(x,x.reserve?'finished':'success');
     else if(x.accounted)queueMicrotask(pump);
   }
 }
 return {feed,submit:(j,input)=>enqueue(j,input,false),reserve:j=>enqueue(j,null,true),report,ticketState,invalidate,resume,configure,revoke,
   callReceipts,callStats:()=>structuredClone(totals),
   stats:()=>({rpm,tpm,concurrency,active:active.size,queued:queue.filter(x=>!x.finished).length,cooldown,retryAfterSource:cooldown>Date.now()?retryAfterSource:null})};
}
