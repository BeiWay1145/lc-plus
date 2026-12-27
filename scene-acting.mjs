import {parseAdvice,frameAdvice} from './acting.mjs';

// One retrieved scene per advice. Keep omission and append in the same LC result.
export function createSceneActing({read,advise,resolveCanon,consumeCanon}){
 let active,last,off,host;
 const history=new Map(),listeners=new Set();
 function subscribe(fn){
   if(typeof fn!=='function')throw TypeError('Expected a listener');
   listeners.add(fn);
   return ()=>listeners.delete(fn);
 }
 function receipt(id){
   if(id===undefined)return last?structuredClone(last):null;
   const record=history.get(id);
   if(!record)return null;
   const {row,stage,items,corpusId,epoch}=record;
   const unresolved=items.filter(item=>item.status==='diverged'&&item.reason!=='omitted');
   return structuredClone({...row,stage,items,unresolved,corpusId,epoch});
 }
 function notify(record,stage){
   record.stage=stage;
   for(const fn of [...listeners]){
     if(last!==record.row)break;
     try{Promise.resolve(fn(receipt(record.row.requestId))).catch(()=>{})}catch{}
   }
 }
 function clear(){
   invalidate();last=null;history.clear();
 }
 function invalidate(){
   active?.abort();active=null;
 }
 async function process(ctx,signal){
   invalidate();
   const control=active=new AbortController();
   const row=last={requestId:ctx?.requestId,reason:'pending',requestedSceneIds:[],
     committed:null,appendAccepted:null,omittedSceneIds:[],keptSceneIds:[]};
   const stop=()=>control.abort();
   const skip=reason=>{row.reason=reason;return undefined};
   signal?.addEventListener('abort',stop,{once:true});
   try{
     if(signal?.aborted||!ctx?.requestId||!ctx.chatId||!['normal','swipe','regenerate'].includes(ctx.generationType))return skip('unsupported');
     const start=read();
     if(start?.chatId!==ctx.chatId)return skip('unbound');
     const scenes=ctx.scenes??[],nodes=new Map();
     for(const hit of scenes){
       if(!hit.nodeId)continue;
       const prev=nodes.get(hit.nodeId);
       // A carried copy protects the whole node regardless of retrieval order.
       if(!prev||hit.source==='carry'||prev.source==='retrieved')nodes.set(hit.nodeId,hit);
     }
     const record={row,items:[],corpusId:ctx.corpusId,epoch:start.epoch,bindingSeq:start.bindingSeq};
     history.set(row.requestId,record);
     if(history.size>32)history.delete(history.keys().next().value);
     const scene=scenes.find(s=>s.source==='retrieved');
     // LC uses zero for no host limit. Keep LCP's own local cap.
     const limit=ctx.budget?.maxChars>0?Math.min(ctx.budget.maxChars,1200):1200;
     const replacements=[],sources=[];
     const render=parts=>'【本局已确认的公开约束】\n'+parts.join('\n');
     let first;
     for(const hit of nodes.values()){
       const rule=resolveCanon?.(ctx,hit);
       if(hit.nodeId===scene?.nodeId)first=rule;
       const status=rule?.status??'unknown';
       const item={nodeId:hit.nodeId,status,reason:status};
       if(rule?.eventId)Object.assign(item,{eventId:rule.eventId,revisionId:rule.revisionId});
       record.items.push(item);
       if(hit.source!=='retrieved'){item.reason=hit.source==='carry'?'carry':'manual';continue}
       if(ctx.canOmitScenes!==true){item.reason='no_permission';continue}
       if(status!=='diverged')continue;
       if(!rule.authorized){item.reason='not_authorized';continue}
       if(!rule.replacement?.trim()){item.reason='missing_replacement';continue}
       if(!hit.text?.trim()){item.reason='no_scene';continue}
       const checked=parseAdvice(rule.replacement,hit.text,300);
       if(!checked.text){item.reason=checked.reason||'invalid_replacement';continue}
       if(Array.from(render([...replacements,checked.text])).length>limit){
         item.reason='budget';continue;
       }
       item.reason='proposed';replacements.push(checked.text);
       sources.push({nodeId:hit.nodeId,eventId:rule.eventId,revisionId:rule.revisionId});
     }
     if(sources.length){
       row.reason='proposed';row.requestedSceneIds=sources.map(x=>x.nodeId);row.sources=sources;
     }else if(ctx.canOmitScenes!==true)row.reason='no_permission';
     else if(!scene?.text?.trim()||nodes.get(scene.nodeId)?.source!=='retrieved')row.reason='no_scene';
     else if(first?.authorized||['diverged','invalid','stale'].includes(first?.status))row.reason='canon_unavailable';
     // Synchronous observation only. Listeners cannot edit the processor output.
     notify(record,'reviewed');
     const current=()=>{
       const now=read();
       return !control.signal.aborted&&last===row&&now?.chatId===ctx.chatId&&now.stamp===start.stamp&&now.epoch===start.epoch&&now.bindingSeq===start.bindingSeq;
     };
     if(!current())return skip('stale');
     if(sources.length){
       if(read().authorized===false)return skip('not_authorized');
       consumeCanon?.();
       return {append:render(replacements),omitSceneIds:[...row.requestedSceneIds]};
     }
     if(row.reason!=='pending')return;
     if(start.remote===false||read().remote===false)return skip('remote_disabled');
     if(scene.text.length>12000)return skip('oversize');
     const answer=await advise(scene.text,control.signal,ctx.requestId);
     if(!current())return skip('stale');
     if(answer?.status!=='success')return skip(answer?.status||'failed');
     const parsed=parseAdvice(answer.text,scene.text);
     if(parsed.reason)return skip(parsed.reason);
     const append=frameAdvice(parsed.text);
     if(ctx.budget?.maxChars>0&&Array.from(append).length>ctx.budget.maxChars)return skip('budget');
     row.reason='proposed';row.requestedSceneIds=[scene.nodeId];
     return {append,omitSceneIds:[scene.nodeId]};
   }catch{return skip(control.signal.aborted?'stale':'failed')}
   finally{
     signal?.removeEventListener('abort',stop);
     if(active===control)active=null;
   }
 }
 function onCommit(r){
   const record=history.get(r?.requestId);
   if(!record||record.row.committed!==null)return;
   const {row,items}=record;
   const omittedSceneIds=[...(r.omittedSceneIds??[])];
   Object.assign(row,{committed:r.committed===true,appendAccepted:r.appendAccepted===true,
     omittedSceneIds,keptSceneIds:[...(r.keptSceneIds??[])]});
   if(row.reason==='proposed'||row.reason==='pending'){
     row.reason=!row.committed?'not_committed':!row.appendAccepted?'not_accepted':
       row.requestedSceneIds.some(id=>omittedSceneIds.includes(id))?'omitted':'append_only';
   }
   for(const item of items){
     if(!row.requestedSceneIds.includes(item.nodeId))continue;
     item.reason=!row.committed?'not_committed':!row.appendAccepted?'not_accepted':
       omittedSceneIds.includes(item.nodeId)?'omitted':'kept';
   }
   // A late receipt is queryable by id but must not signal a new turn.
   const now=read();
   if(last===row&&now&&now.epoch===record.epoch&&now.bindingSeq===record.bindingSeq)notify(record,'committed');
   else record.stage='committed';
 }
 const ready=()=>{
   const lc=host?.LoreCodex;
   if(off)return true;
   if(lc?.apiVersion!==1||!['append','omitScenes','receipt','inheritOnQuiet'].every(k=>lc.capabilities?.includes(k)))return false;
   off=lc.registerProcessor({id:'lc-plus-acting',label:'LC Plus · 原幕演绎',priority:90,
     canOmitScenes:true,inheritOnQuiet:false,timeoutMs:32000,process,onCommit});
   return true;
 };
 function disconnect(){
   clear();listeners.clear();off?.();off=null;
   host?.removeEventListener('lorecodex:ready',ready);host=null;
 }
 function attach(target){
   if(host!==target){disconnect();host=target;host.addEventListener('lorecodex:ready',ready)}
   return ready();
 }
 return {process,onCommit,receipt,subscribe,clear,invalidate,attach,disconnect,available:()=>!!off};
}
