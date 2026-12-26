import {clean,check,uid} from './journal.mjs';
import {policiesFor,selectSections} from './sections.mjs';
import {topicScorer} from './habitat.mjs';

// Simulation only. No provider discovery or transport in 0.22.0.
async function local({requestId,query,context,candidates}){
 const score=topicScorer(query+' '+context);
 const ranked=candidates.map(({id,text})=>({id,score:score(text)}))
   .filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
 return {requestId,status:'ok',ranked,requestsSent:0};
}
const answer=(status,requestsSent=0,sectionIds=[])=>({status,requestsSent,sectionIds});
const failures=new Set(['denied','unavailable','failed','timeout','cancelled']);
const count=n=>Number.isSafeInteger(n)&&n>=0;

function prepare(ledger,s,q){
 check(q.target==='guidance'&&Array.isArray(q.sectionPolicy)&&q.sectionPolicy.length===1,'single perspective');
 const [{actorId,version}]=q.sectionPolicy;
 const p=ledger.rankProfile(s,actorId,version);
 check(p&&actorId!=='player','missing profile');
 const policy=policiesFor(q,[p]).get(actorId);
 const {providedFactIds=[],budget=900,mode}=q;
 check(Array.isArray(providedFactIds)&&providedFactIds.every(x=>clean(x,200)===x)&&count(budget),'invalid limits');
 check(['local','decision'].includes(mode)&&Array.isArray(q.candidates)&&q.candidates.length<=256,'invalid request');
 const provided=new Set(providedFactIds),seen=new Set(),ids=new Map(),candidates=[];
 const rows=new Map(p.sections.map(r=>[r.id,r]));
 for(const item of q.candidates){
   const id=item.sectionId,row=rows.get(id);
   check(!seen.has(id)&&row,'invalid section');seen.add(id);
   if(!policy.allowed.has(id)||row.factIds.some(f=>provided.has(f))||
      !policy.maxSections||policy.caps.get(row.type)===0||!policy.bodyBudget||!budget)continue;
   // Never use profile text as a fallback for a missing approved summary.
   const text=clean(item.summary,300),opaque=uid();
   ids.set(opaque,id);candidates.push({id:opaque,text});
 }
 const deadlineMs=q.deadlineMs??Date.now()+5000;
 check(Number.isSafeInteger(deadlineMs)&&deadlineMs<=Date.now()+60000,'invalid deadline');
 const request={requestId:uid(),mode,deadlineMs,candidates,query:clean(q.query,300),
   context:q.context===undefined||q.context===''?'':clean(q.context,300)};
 function fit(ranked){
   check(Array.isArray(ranked)&&ranked.length<=ids.size,'invalid ranking');
   const order=new Map();
   for(const {id,score} of ranked){
     check(ids.has(id)&&!order.has(ids.get(id))&&(score===undefined||Number.isFinite(score)),'invalid id or score');
     order.set(ids.get(id),ranked.length-order.size);
   }
   return selectSections(p,'',provided,policy,{order,available:Math.min(budget,3600)}).map(x=>x.ref.sectionId);
 }
 return {request,fit};
}

export function createRanking({ledger,settings,target,provider=local,isQuiet=()=>false}){
 let permit,active,notify=()=>{};
 const totals={calls:0,requestsSent:0,unknown:0};
 const valid=()=>permit&&permit.chat===target()&&ledger.matches(permit.scope);
 const stats=()=>({...totals,enabled:!!valid()&&permit.enabled,providerAllowed:!!valid()&&permit.providerAllowed});
 function reset(){
   permit=null;active?.('stale');notify();
 }
 function configure({enabled,providerAllowed}){
   reset();
   const {scope,status}=ledger.state(),chat=target();
   if(status==='ready'&&chat)permit={scope,chat,enabled:enabled===true,providerAllowed:providerAllowed===true};
   notify();return stats();
 }
 async function preview(scope,q={}){
   if(isQuiet()||q?.generationType==='quiet')return answer('quiet');
   const cfg=settings(),s={...scope};
   if(!ledger.matches(s))return answer('stale');
   if(!stats().enabled||!cfg.recall||!cfg.guidance)return answer('disabled');
   if(!permit.providerAllowed||q?.approved!==true||q.mode==='decision'&&!cfg.remote)return answer('denied');
   if(!['normal','swipe','regenerate'].includes(q.generationType))return answer('invalid');
   const {signal}=q;
   if(signal?.aborted)return answer('cancelled');
   let request,fit,key;
   try{
     if(signal&&typeof signal.addEventListener!=='function')return answer('invalid');
     key=JSON.stringify(q);
     ({request,fit}=prepare(ledger,s,q));
   }catch{return answer('invalid')}
   const {deadlineMs,requestId,mode}=request;
   if(deadlineMs<=Date.now())return answer('timeout');
   active?.('stale');
   if(!request.candidates.length)return answer('ok');
   if(mode==='decision'&&provider===local)return answer('unavailable');
   const ctrl=new AbortController(),grant=permit;
   let stop,reason,timer;
   const interrupted=new Promise(resolve=>{
     stop=status=>{
       if(reason)return;
       reason=status;resolve(null);ctrl.abort();
     };
   });
   active=stop;
   const cancel=()=>stop('cancelled');
   signal?.addEventListener('abort',cancel,{once:true});
   timer=setTimeout(()=>stop('timeout'),deadlineMs-Date.now());
   totals.calls++;totals.unknown++;
   let sent=null;
   try{
     // Keep the accounting handler alive after cancellation. A late receipt
     // may settle the counter, but cannot reactivate a discarded selection.
     const work=Promise.resolve(provider(request,ctrl.signal)).then(r=>{
       if(r?.requestId===requestId&&count(r.requestsSent)){
         sent=r.requestsSent;totals.requestsSent+=sent;totals.unknown--;notify();
       }
       return r;
     });
     const r=await Promise.race([work,interrupted]);
     if(reason)return answer(reason,sent);
     if(Date.now()>=deadlineMs)return answer('timeout',sent);
     const now=settings();
     if(grant!==permit||!valid()||isQuiet()||!now.guidance||!now.recall||
       mode==='decision'&&!now.remote||key!==JSON.stringify(q))return answer('stale',sent);
     if(sent===null||mode==='local'&&sent!==0||!Array.isArray(r.ranked))return answer('invalid',sent);
     if(r.status!=='ok')return answer(failures.has(r.status)&&!r.ranked.length?r.status:'invalid',sent);
     try{return answer('ok',sent,fit(r.ranked))}catch{return answer('invalid',sent)}
   }catch{return answer(reason??'failed',sent)}
   finally{
     clearTimeout(timer);signal?.removeEventListener('abort',cancel);
     if(active===stop)active=null;
     notify();
   }
 }
 function mount($,feedback){
   const a=$('rank-enable'),b=$('rank-provider'),line=$('rank-stats');
   notify=()=>{
     if(!line.isConnected){notify=()=>{};return}
     const x=stats();
     a.checked=x.enabled;b.checked=x.providerAllowed;
     line.textContent='本页评分 '+x.calls+' 次 · 远端请求 '+x.requestsSent+' 次 · 次数未确认 '+x.unknown+' 项';
   };
   a.onchange=b.onchange=()=>{
     configure({enabled:a.checked,providerAllowed:b.checked});
     if(!permit)feedback?.('请先同步当前卡侧快照');
   };
   notify();
 }
 return {preview,stats,reset,configure,mount};
}
