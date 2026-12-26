import {readPending,matchesPrefix} from './batch.mjs';
import {readSections,selectSections} from './sections.mjs';
import {normalizeFact} from './key-facts.mjs';
import {clean,check} from './journal.mjs';
import {profile,retrieve,topicScorer} from './habitat.mjs';
const fields=['worldId','lineageId','instanceId','branchId','messageId','candidateId','commitId','parentCommitId','attemptId','permissionRevision','epoch'];
const key=(s,count=fields.length)=>JSON.stringify(fields.slice(0,count).map(k=>s?.[k]));
const id=x=>{check(clean(x,200)===x,'invalid id');return x};
const list=xs=>xs.map(id);
const time=t=>{check(Number.isFinite(t),'invalid time');return t};
const result=status=>({status,reason:status,items:[],refs:[],skipped:[]});
// An explicit audience narrows public recall. A later learning record overrides participation.
function visible(e,actor,asOf,audience){
 const row=audience.find(x=>x.actorId===actor);
 if(!row?.eventIds.includes(e.eventId))return false;
 const records=e.knowledge.filter(k=>k.viewerId===actor);
 return records.length?records.some(k=>k.learnedAt<=asOf):e.actorIds.includes(actor);
}
// A perspective uses a single time slice. Never combine two channels or fall
// back to an earlier exportable summary when the newest record has none.
function knowledgeAt(event,viewer,asOf){
 let latest,ambiguous=false;
 for(const row of event.knowledge){
   if(row.viewerId!==viewer||row.learnedAt>asOf)continue;
   if(!latest||row.learnedAt>latest.learnedAt){latest=row;ambiguous=false}
   else if(row.learnedAt===latest.learnedAt)ambiguous=true;
 }
 return ambiguous?null:latest;
}
function memorySource(e,personal){
 if(!personal)return e.source;
 const {commitId,messageId,candidateId}=e.source;
 return {commitId,messageId,candidateId};
}
function favoritesFor(scope,q){
 const selected=new Set();
 if(q.favorites===undefined)return selected;
 check(Array.isArray(q.favorites)&&q.favorites.length<=1024,'invalid favorites');
 // Only projections from the current branch. A pure bookmark has no event identity.
 for(const f of q.favorites){
   if(!f||f.branchId!==scope.branchId||f.viewerId!==q.viewerId)continue;
   const fields=[f.eventId,f.revisionId,f.commitId,f.messageId,f.candidateId];
   if(fields.every(v=>typeof v==='string'&&v.length<=200&&v.trim()))selected.add(JSON.stringify(fields));
 }
 return selected;
}
function normalize(e){
 const a=e.source;
 const entry={continuity:e.continuity==='open'?'open':'normal',eventId:id(e.eventId),revisionId:id(e.revisionId),previousRevisionId:e.previousRevisionId==null?null:id(e.previousRevisionId),
   source:{commitId:id(a.commitId),messageId:id(a.messageId),candidateId:id(a.candidateId),locator:clean(a.locator,300)},
   happenedAt:time(e.happenedAt),placeIds:list(e.placeIds),actorIds:list(e.actorIds),factIds:list(e.factIds),
   publicSummary:e.publicSummary?clean(e.publicSummary,600):'',
   knowledge:e.knowledge.map(k=>({viewerId:id(k.viewerId),channel:id(k.channel),learnedAt:time(k.learnedAt),summary:clean(k.summary,600),
     guidanceSummary:k.guidanceSummary==null||k.guidanceSummary===''?'':clean(k.guidanceSummary,600)})),
   replaces:list(e.replaces??[]),revokes:list(e.revokes??[])};
 entry.keyFact=normalizeFact(e.keyFact,entry);
 return entry;
}
const sceneKey=(corpusId,nodeId)=>JSON.stringify([corpusId,nodeId]);
function canonRules(input){
 const rules=new Map();
 for(const x of input){
   const key=sceneKey(id(x.corpusId),id(x.nodeId));
   check(!rules.has(key)&&['compatible','diverged'].includes(x.status),'ambiguous scene');
   const replacement=x.replacement===undefined?null:clean(x.replacement,300);
   check(!replacement||x.status==='diverged','unexpected replacement');
   rules.set(key,{status:x.status,eventId:id(x.eventId),revisionId:id(x.revisionId),replacement});
 }
 return rules;
}
export function createLedger(onChange=()=>{}){
 let bound,ready=false,cache,signature;
 const epochs=new Map();
 function nextEpoch(s){
   try{
     fields.slice(0,3).forEach(f=>id(s[f]));
     const n=(epochs.get(key(s,3))??0)+1;
     return Number.isSafeInteger(n)?n:null;
   }catch{return null}
 }
 const matches=s=>!!bound&&key(s)===key(bound);
 function invalidate(instanceId,epoch){
   if(instanceId!==undefined&&(bound?.instanceId!==instanceId||bound?.epoch!==epoch))return {status:'stale'};
   ready=false;bound=null;signature=null;onChange();return {status:'unbound'}}
 function bind(s){
   try{
     for(const k of fields.slice(0,-1))if(k!=='parentCommitId'||s[k]!==null)id(s[k]);
     check(Number.isSafeInteger(s.epoch)&&s.epoch>=0,'epoch');
     if(matches(s))return {status:'bound'};
     const space=key(s,3);
     if((epochs.get(space)??-1)>=s.epoch)return {status:'stale'};
     invalidate();epochs.set(space,s.epoch);
     bound=Object.fromEntries(fields.map(k=>[k,s[k]]));
     if(cache&&(key(cache.scope,4)!==key(bound,4)||cache.scope.permissionRevision!==s.permissionRevision))cache=null;
     return {status:'bound'};
   }catch{invalidate();return {status:'invalid'}}
 }
 function sync(s,p){
   if(!matches(s))return result('stale');
   try{
     const delta=p.mode==='delta';
     check(delta||p.mode==='snapshot','mode');
     const path=list(p.path),entries=p.entries.map(normalize),dead=list(p.tombstones??[]);
     const pathIds=new Set(path);
     check(pathIds.size===path.length&&path.at(-1)===s.commitId,'path');
     const pendingTurns=readPending(p.pendingTurns,path,s);
     const profiles=p.profiles===undefined?(delta?cache?.profiles:[]):p.profiles.map(row=>{
       if(row.sections!==undefined){
         const actor=id(row.id);
         check(actor!=='@player'&&!/\s/.test(actor)&&actor.length<=80&&
           (row.factIds===undefined||Array.isArray(row.factIds)&&!row.factIds.length),'invalid section profile');
         return {id:actor,name:clean(row.name,60),version:id(row.version),factIds:[],sections:readSections(row.sections)};
       }
       const {name,body}=profile(s.worldId,{id:id(row.id),name:row.name,body:row.body});
       return {id:row.id,name,body,version:id(row.version),factIds:list(row.factIds??[])};
     });
     if(profiles)check(new Set(profiles.map(x=>x.id)).size===profiles.length,'duplicate profile');
     // Explicit lists are complete, even for delta. A delta without one inherits the parent.
     check(p.canon===undefined||Array.isArray(p.canon),'invalid canon');
     const canon=p.canon===undefined&&delta?cache?.canon??new Map():canonRules(p.canon??[]);
     const canonAsOf=p.canonAsOf===undefined?null:time(p.canonAsOf);
     const sig=JSON.stringify([[...canon],canonAsOf,profiles,p.mode,p.baseCommitId,path,pendingTurns,entries,dead,p.preferences??null]);
     if(ready&&signature===sig)return {status:'duplicate',commitId:s.commitId};
     if(ready)return {status:'conflict'};
     if(delta&&(!cache||p.baseCommitId!==cache.scope.commitId||p.baseCommitId!==s.parentCommitId||path.at(-2)!==p.baseCommitId||
       cache.path.some((v,i)=>path[i]!==v)))return result('needSnapshot');
     const rows=new Map(delta?cache.rows:[]),seen=new Set(),removed=new Set(delta?cache.removed:[]);
     for(const e of entries){
       const a=e.source,old=rows.get(e.eventId);
       check(pathIds.has(a.commitId)&&!seen.has(e.eventId),'foreign or duplicate source');
       if(a.commitId===s.commitId)check(a.messageId===s.messageId&&a.candidateId===s.candidateId,'candidate');
       seen.add(e.eventId);
       if(old&&old.revisionId===e.revisionId){
         if(JSON.stringify(old)!==JSON.stringify(e))return result('conflict');
         continue;
       }
       if(delta&&(old?.revisionId??null)!==e.previousRevisionId)return result('needSnapshot');
       rows.set(e.eventId,e);
       for(const x of [...e.replaces,...e.revokes])removed.add(x);
     }
     for(const x of dead)removed.add(x);
     const preferences=structuredClone(p.preferences??(delta?cache.preferences:{}));
     const ordered=[...rows.values()].filter(e=>!removed.has(e.eventId)).sort((a,b)=>b.happenedAt-a.happenedAt);
     const byActor=new Map();
     for(const e of ordered)for(const actor of new Set(e.actorIds)){
       if(!byActor.has(actor))byActor.set(actor,[]);
       byActor.get(actor).push(e);
     }
     cache={scope:bound,profiles,path,pendingTurns,rows,removed,preferences,ordered,byActor,canon,canonAsOf};signature=sig;ready=true;
     return {status:'applied',commitId:s.commitId};
   }catch{return result('invalid')}
 }
 function checkCanon(s,{corpusId,nodeId,asOf}={}){
   if(!ready||!matches(s))return {status:'stale'};
   if(!Number.isFinite(asOf)||typeof corpusId!=='string'||typeof nodeId!=='string')return {status:'invalid'};
   const rule=cache.canon.get(sceneKey(corpusId,nodeId));
   const e=rule&&cache.rows.get(rule.eventId);
   if(!e||cache.removed.has(e.eventId)||e.revisionId!==rule.revisionId||e.happenedAt>asOf||!e.publicSummary)return {status:'unknown'};
   return {status:rule.status,eventId:rule.eventId,revisionId:rule.revisionId};
 }
 function sceneRule(corpusId,nodeId){
   if(!ready||!cache.canon.size)return null;
   const verdict=checkCanon(bound,{corpusId,nodeId,asOf:cache.canonAsOf});
   if(verdict.status!=='diverged')return verdict;
   return {...verdict,replacement:cache.canon.get(sceneKey(corpusId,nodeId)).replacement};
 }
 function recall(s,q={}){
   if(!matches(s)||!ready)return result(bound?'stale':'unbound');
   try{
     id(q.viewerId);id(q.purpose);time(q.asOf);
     const personal=q.memoryView==='personal';
     check(q.memoryView===undefined||personal,'unknown memory view');
     const favorites=favoritesFor(s,q);
     if(personal||favorites.size){
       check(Array.isArray(q.audience)&&new Set(q.audience.map(a=>id(a.actorId))).size===q.audience.length&&
         q.audience.every(a=>Array.isArray(a.eventIds)&&a.eventIds.every(v=>id(v)))&&
         q.audience.some(a=>a.actorId===q.viewerId),'explicit audience required');
     }
     if(personal){
       check(q.purpose==='review'||q.purpose==='guidance','invalid memory purpose');
       check(q.publicOnly===undefined||typeof q.publicOnly==='boolean','invalid visibility');
       if(q.eventIds!==undefined)list(q.eventIds);
     }
     const localView=personal&&q.purpose==='review'&&!q.publicOnly;
     let overBudget=false;
     const budgetExcluded=[],items=[],refs=[],skipped=[],omittedFactIds=new Set(),used=new Set(list(q.providedFactIds??[]));
     let left=Math.min(6000,q.budget??1200);
     check(Number.isSafeInteger(left)&&left>=0,'budget');
     const source=!q.audience&&q.actorIds?.length===1?cache.byActor.get(q.actorIds[0])??[]:cache.ordered;
     const score=topicScorer(q.topic),ranked=[];
     for(const e of source){
       if(cache.removed.has(e.eventId)||e.happenedAt>q.asOf)continue;
       if(q.audience&&!visible(e,q.viewerId,q.asOf,q.audience))continue;
       const k=personal?knowledgeAt(e,q.viewerId,q.asOf):
         e.knowledge.filter(k=>k.viewerId===q.viewerId&&k.learnedAt<=q.asOf).sort((a,b)=>b.learnedAt-a.learnedAt)[0];
       const text=personal?(localView?k?.summary:k?.guidanceSummary):
         (!q.publicOnly&&q.purpose!=='guidance'&&k?.summary)||e.publicSummary;
       if(!text||(personal?q.eventIds!==undefined:q.eventIds?.length)&&!q.eventIds.includes(e.eventId)||
          ['actorIds','placeIds'].some(f=>q[f]?.length&&!q[f].some(x=>e[f].includes(x))))continue;
       const relevance=score(text);
       if(q.relevantOnly&&!relevance&&e.continuity!=='open')continue;
       const favorite=!!relevance&&favorites.size>0&&favorites.has(JSON.stringify([
         e.eventId,e.revisionId,e.source.commitId,e.source.messageId,e.source.candidateId]));
       ranked.push({e,text,favorite,k,priority:(relevance?100:0)+Math.min(40,relevance)+(e.continuity==='open'?50:0)});
     }
     if(q.topic||q.relevantOnly)ranked.sort((a,b)=>b.priority-a.priority||Number(b.favorite)-Number(a.favorite));
     for(const {e,text,favorite,k} of ranked){
       const overlaps=e.factIds.filter(x=>used.has(x));
       if(overlaps.length){
         overlaps.forEach(x=>omittedFactIds.add(x));
         const collateralFactIds=e.factIds.filter(x=>!used.has(x));
         skipped.push({eventId:e.eventId,revisionId:e.revisionId,source:memorySource(e,personal),matchedFactIds:overlaps,
           collateralFactIds,reason:collateralFactIds.length?'partial_overlap':'full_overlap'});
         continue;
       }
       // Charge the same scope label and separator as prepare() before consuming
       // the event or its fact keys. A longer favorite must not crowd out a fit.
       const size=Array.from(text).length+(personal&&q.framed===true?
         Array.from('【知情范围 '+viewerLabel(s,q.viewerId)+'】').length+Number(items.length>0):0);
       if(size>left){
         overBudget=true;
         if(q.diagnostics)budgetExcluded.push({eventId:e.eventId,revisionId:e.revisionId,reason:'budget'});
         continue;
       }
       left-=size;e.factIds.forEach(x=>used.add(x));
       if(personal)items.push({eventId:e.eventId,text,public:false,viewerId:q.viewerId,
         ...(localView?{channel:k.channel,learnedAt:k.learnedAt}:{})});
       else items.push({eventId:e.eventId,text,public:text===e.publicSummary,actorIds:e.actorIds,placeIds:e.placeIds});
       refs.push({eventId:e.eventId,revisionId:e.revisionId,
         source:memorySource(e,personal),
         factIds:e.factIds,...(favorite?{favorite:true}:{}),...(personal?{viewerId:q.viewerId,memoryView:'personal'}:{})});
     }
     return structuredClone({status:items.length?'success':'empty',reason:items.length?'matched':overBudget?'budget':skipped.length?'overlap':'no_match',items,refs,skipped,...(q.diagnostics?{budgetExcluded}:{}),omittedFactIds:[...omittedFactIds]});
   }catch{return result('invalid')}
 }
 const state=()=>({status:ready?'ready':bound?'needSnapshot':'unbound',scope:bound&&{...bound},preferences:ready?structuredClone(cache.preferences):{}});
 // Only inspect selected public sources. Never include knowledge summaries.
 function selectedFacts(s,refs,focus,asOf,audience){
   if(!matches(s)||!ready||!Number.isFinite(asOf))return [];
   const out=[],seen=new Set();
   for(const {eventId,revisionId} of refs){
     const e=cache.rows.get(eventId);
     if(!e?.keyFact||cache.removed.has(eventId)||e.revisionId!==revisionId||e.happenedAt>asOf)continue;
     const f=e.keyFact;
     if(!f.knownBy.some(id=>id!=='player'&&focus.includes(id)&&(!audience||visible(e,id,asOf,audience))))continue;
     if(audience&&f.knownBy.some(id=>focus.includes(id)&&!visible(e,id,asOf,audience)))continue;
     if(f.knownBy.some(id=>{
       const history=e.knowledge.filter(k=>k.viewerId===id);
       return history.length&&!history.some(k=>k.learnedAt<=asOf);
     }))continue;
     const signature=JSON.stringify([f.condition,f.effect,[...f.knownBy].sort()]);
     if(seen.has(signature))continue;
     seen.add(signature);
     const knownBy=f.knownBy.map(id=>cache.profiles.find(p=>p.id===id)?.name??id);
     out.push({eventId,revisionId,fact:{...f,knownBy}});
   }
   return out;
 }
 function viewers(s,eventId,focus,asOf,audience){
   const e=ready&&matches(s)&&cache.rows.get(eventId);
   return e?focus.filter(id=>visible(e,id,asOf,audience)):[];
 }
 function viewerLabel(s,id){
   return ready&&matches(s)?cache.profiles.find(p=>p.id===id)?.name??id:id;
 }
 function revision(s,eventId){
   if(!matches(s)||!ready)return null;
   const e=cache.rows.get(eventId);
   return {revoked:cache.removed.has(eventId),revisionId:e?.revisionId,previousRevisionId:e?.previousRevisionId};
 }
 function choose(s,q,policies){
   if(!matches(s)||!ready||!q.topic?.trim())return [];
   const score=topicScorer(q.topic),ranked=[],provided=new Set(q.providedFactIds||[]);
   const authorized=new Map(q.profileIds.map(p=>[p.id,p.version]));
   const candidates=cache.profiles.filter(p=>(!q.audience||q.audience.some(x=>x.actorId===p.id))&&authorized.has(p.id)&&authorized.get(p.id)===p.version&&p.id!=='player');
   for(const p of candidates){
     const named=q.topic.toLowerCase().includes(p.name.toLowerCase());
     if(named&&candidates.some(x=>x!==p&&x.name.toLowerCase()===p.name.toLowerCase()))continue;
     const hits=habitat(s,p.id,p.version,q.topic,provided,policies?.get(p.id),{available:Math.min(3600,q.budget??800)});
     let best=0;
     for(const e of q.eventsEnabled===false?[]:q.audience?cache.ordered:cache.byActor.get(p.id)??[]){
       if(q.audience&&!visible(e,p.id,q.asOf,q.audience))continue;
       if(e.happenedAt>q.asOf||!e.publicSummary||e.factIds.some(x=>provided.has(x))||
          q.placeIds?.length&&!q.placeIds.some(id=>e.placeIds.includes(id))||
          q.eventIds?.length&&!q.eventIds.includes(e.eventId))continue;
       const value=score(e.publicSummary);
       if(value)best=Math.max(best,Math.min(40,value)+(e.continuity==='open'?50:0));
     }
     const weight=(named?200:0)+best+hits.length*5;
     if(weight)ranked.push({id:p.id,weight,named,basis:[...(named?['name']:[]),...(best?['event']:[]),...(hits.length?['habitat']:[])]});
   }
   return ranked.sort((a,b)=>b.weight-a.weight).slice(0,q.maxFocus??2);
 }
 function habitat(s,actor,version,topic,provided,policy,options){
   if(!matches(s)||!ready)return [];
   const p=cache.profiles.find(x=>x.id===actor&&x.version===version);
   if(!p||p.factIds.some(x=>provided.has(x)))return [];
   if(p.sections)return selectSections(p,topic,provided,policy,options);
   if(policy)return []; // Never apply a section allow-list to an unsegmented body.
   return retrieve(p,topic,200).map(h=>({text:p.name+' · '+h.text,ref:{kind:'habitat',id:p.id,actorId:p.id,version:p.version,source:h.source,factIds:[...p.factIds]}}));
 }
 // Private comparison of the effective view, including delta → snapshot transitions.
 function viewKey(){
   if(!ready)return null;
   return JSON.stringify([cache.path,[...cache.rows],Array.from(cache.removed).sort(),cache.profiles,cache.preferences,[...cache.canon],cache.canonAsOf]);
 }
 function rankProfile(s,actor,version){
   if(!ready||!matches(s))return null;
   const p=cache.profiles.find(x=>x.id===actor&&x.version===version);
   return p?.sections?structuredClone(p):null;
 }
 const selectedPath=s=>ready&&matches(s)?[...cache.path]:null;
 const batchMatches=(s,sources)=>ready&&matches(s)&&matchesPrefix(cache.pendingTurns,sources);
 return {batchMatches,selectedPath,rankProfile,bind,sync,recall,checkCanon,sceneRule,invalidate,state,revision,nextEpoch,habitat,viewerLabel,viewers,selectedFacts,choose,viewKey,matches:s=>ready&&matches(s)};
}
