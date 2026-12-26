import {parseAdvice,frameAdvice} from './acting.mjs';

// One retrieved scene per advice. Keep omission and append in the same LC result.
export function createSceneActing({read,advise,resolveCanon,consumeCanon}){
 let active,last,off,host;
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
     if(ctx.canOmitScenes!==true)return skip('no_permission');
     const start=read();
     if(start?.chatId!==ctx.chatId)return skip('unbound');
     const scene=ctx.scenes?.find(s=>s.source==='retrieved');
     if(!scene?.nodeId||!scene.text?.trim()||ctx.scenes.some(s=>s.source==='carry'&&s.nodeId===scene.nodeId))return skip('no_scene');
     if(resolveCanon){
       const replacements=[],seen=new Set(),sources=[];
       let first;
       for(const hit of ctx.scenes){
         if(hit.source!=='retrieved'||!hit.nodeId||seen.has(hit.nodeId)||
           ctx.scenes.some(x=>x.nodeId===hit.nodeId&&x.source==='carry'))continue;
         const rule=resolveCanon(ctx,hit);
         if(hit===scene)first=rule;
         if(!rule?.authorized||rule.status!=='diverged'||!rule.replacement)continue;
         const checked=parseAdvice(rule.replacement,hit.text,300);
         if(!checked.text)continue;
         const next=[...replacements,checked.text];
         const append='【本局已确认的公开约束】\n'+next.join('\n');
         if(Array.from(append).length>Math.min(ctx.budget?.maxChars||1200,1200))continue;
         replacements.push(checked.text);
         seen.add(hit.nodeId);
         sources.push({nodeId:hit.nodeId,eventId:rule.eventId,revisionId:rule.revisionId});
       }
       if(replacements.length){
         consumeCanon?.();
         row.reason='proposed';row.requestedSceneIds=[...seen];row.sources=sources;
         return {append:'【本局已确认的公开约束】\n'+replacements.join('\n'),omitSceneIds:[...seen]};
       }
       if(first?.authorized||first?.status==='diverged'||first?.status==='invalid')return skip('canon_unavailable');
     }
     if(scene.text.length>12000)return skip('oversize');
     const answer=await advise(scene.text,control.signal,ctx.requestId);
     const end=read();
     if(control.signal.aborted||last!==row||end?.chatId!==ctx.chatId||end?.stamp!==start.stamp)return skip('stale');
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
   if(!last||last.requestId!==r?.requestId||last.committed!==null)return;
   const omittedSceneIds=[...(r.omittedSceneIds??[])];
   Object.assign(last,{committed:r.committed===true,appendAccepted:r.appendAccepted===true,
     omittedSceneIds,keptSceneIds:[...(r.keptSceneIds??[])]});
   if(last.reason==='proposed'||last.reason==='pending'){
     last.reason=!last.committed?'not_committed':!last.appendAccepted?'not_accepted':
       last.requestedSceneIds.some(id=>omittedSceneIds.includes(id))?'omitted':'append_only';
   }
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
   invalidate();last=null;off?.();off=null;
   host?.removeEventListener('lorecodex:ready',ready);host=null;
 }
 function attach(target){
   if(host!==target){disconnect();host=target;host.addEventListener('lorecodex:ready',ready)}
   return ready();
 }
 return {process,onCommit,receipt:()=>last?structuredClone(last):null,invalidate,attach,disconnect,available:()=>!!off};
}
