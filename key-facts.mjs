// Card-authored public conditions, never model-generated state changes.
function clause(value){
 if(typeof value!=='string'||!value.trim()||Array.from(value).length>100||
    /[\u0000-\u001f\u007f\u2028\u2029<>{}“”「」『』"`]/u.test(value))throw Error('invalid key fact');
 return value.trim();
}

export function normalizeFact(fact,event){
 if(fact==null)return null;
 const ids=fact.knownBy;
 if(!event.publicSummary||!Array.isArray(ids)||!ids.length||ids.length>8||
    new Set(ids).size!==ids.length||ids.some(id=>!event.actorIds.includes(id)))throw Error('invalid key fact scope');
 return {condition:clause(fact.condition),effect:clause(fact.effect),knownBy:[...ids]};
}

export function composeFacts(advice,facts){
 if(!facts.length)return advice;
 const lines=facts.map(f=>'仅'+f.knownBy.join('、')+'知情｜条件：'+f.condition+'｜约束：'+f.effect);
 return [advice,'【已确认约定与条件】仅约束相关人物。条件未必已满足，不主动安排触发，不向旁人解释，不回放旧场景。',...lines].join('\n');
}

export function fitFacts(advice,entries,budget){
 const selected=[],sources=[],omitted=[];
 for(const {fact,eventId,revisionId} of entries){
   const ref={eventId,revisionId};
   if(selected.length>=4||Array.from(composeFacts(advice,[...selected,fact])).length>budget){
     omitted.push({...ref,reason:selected.length>=4?'limit':'budget'});
     continue;
   }
   selected.push(fact);
   sources.push(ref);
 }
 return {text:composeFacts(advice,selected),keyFactCount:selected.length,keyFactRefs:sources,keyFactSkipped:omitted};
}
