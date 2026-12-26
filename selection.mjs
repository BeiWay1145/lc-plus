import {topicScorer} from './habitat.mjs';

// Shadow selection only. The caller supplies public data, never the ledger itself.
export async function rankCandidates(input,selector){
 const out=(status,keys=[])=>({status,keys});
 const invalid=()=>out('invalid');
 let timer;
 const controller=new AbortController();
 const abort=()=>controller.abort();
 const {query,state,actors,candidates,timeoutMs=5000,signal}=input??{};
 try{
   if(typeof query!=='string'||typeof state!=='string'||!Array.isArray(actors)||actors.some(x=>typeof x!=='string')||
     !Array.isArray(candidates)||candidates.length>256||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)return invalid();
   const rows=candidates.filter(c=>c.blocked==null||c.blocked===false).map(({key,text})=>({key,text}));
   const valid=new Set(rows.map(r=>r.key));
   if(valid.size!==rows.length||rows.some(r=>typeof r.key!=='string'||!r.key.trim()||typeof r.text!=='string'||!r.text.trim()))return invalid();
   if(signal?.aborted)return out('cancelled');
   if(!rows.length)return out('success');
   if(!selector){
     const score=topicScorer(query+' '+state);
     const terms=new Set(Array.from(state).filter(c=>/[\p{L}\p{N}]/u.test(c)));
     const freq=new Map();
     for(const c of terms)freq.set(c,rows.filter(r=>r.text.includes(c)).length);
     const ranked=rows.map(({key,text})=>{
       let weight=score(text);
       for(const [c,n] of freq)if(text.includes(c))weight+=1/(n+1);
       return {key,weight};
     }).sort((a,b)=>b.weight-a.weight);
     return out('success',ranked.filter(x=>x.weight>=1&&x.weight>=ranked[0].weight*.75).slice(0,2).map(x=>x.key));
   }
   signal?.addEventListener('abort',abort,{once:true});
   const stopped=new Promise(resolve=>controller.signal.addEventListener('abort',()=>resolve(null),{once:true}));
   timer=setTimeout(abort,timeoutMs);
   const keys=await Promise.race([stopped,selector({query,state,actors:[...actors],candidates:rows},controller.signal)]);
   if(controller.signal.aborted)return out(signal?.aborted?'cancelled':'timeout');
   if(!Array.isArray(keys)||new Set(keys).size!==keys.length||keys.some(k=>!valid.has(k)))return invalid();
   return out('success',[...keys]);
 }catch{return out('failed')}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',abort)}
}

const fields=['focus','autoFocus','maxFocus','topic','profileIds','providedFactIds','eventIds','eventsEnabled',
 'placeIds','audience','budget','keyFacts','asOf','reserveAdvice','target','listenerIds','sectionPolicy','memoryView','viewerId','favorites'];
export function selectionKey(q){
 return JSON.stringify(fields.map(k=>[k,q[k]!==undefined,q[k]]));
}

