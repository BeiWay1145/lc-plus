import {check,clean} from './journal.mjs';
import {topicScorer} from './habitat.mjs';

const cost=text=>Array.from(text).length;
function token(value){
 check(clean(value,200)===value,'invalid section identifier');
 return value;
}
function tokens(values){
 check(Array.isArray(values)&&new Set(values).size===values.length,'invalid section list');
 return Array.from(values,token);
}
const count=value=>Number.isSafeInteger(value)&&value>=0;

// No fallback copy of body is retained for a segmented profile.
export function readSections(rows){
 check(Array.isArray(rows)&&rows.length<=512,'invalid sections');
 const ids=new Set();
 let total=0;
 return Array.from(rows,row=>{
   const id=token(row.id),type=token(row.type),text=clean(row.text,7200);
   total+=cost(text);
   check(!ids.has(id)&&total<=60000&&!text.includes(String.fromCharCode(96)),'invalid section');
   ids.add(id);
   return {id,type,text,factIds:tokens(row.factIds===undefined?[]:row.factIds),tags:tokens(row.tags===undefined?[]:row.tags)};
 });
}

// Applicability and the actual listeners are resolved by the card before this call.
export function policiesFor(q,profiles){
 const policies=new Map();
 if(q.sectionPolicy===undefined)return policies;
 check(['guidance','rp'].includes(q.target)&&Array.isArray(q.sectionPolicy),'invalid section scope');
 tokens(q.listenerIds);
 for(const row of q.sectionPolicy){
   const {actorId,version,allowed,prefer=[],bodyBudget=200,maxSections=2,typeCaps={}}=row;
   check(!policies.has(actorId)&&profiles.some(p=>p.id===actorId&&p.version===version),'invalid profile policy');
   // A card iframe has its own Object.prototype. Accept plain records from either realm.
   const proto=typeCaps&&Object.getPrototypeOf(typeCaps);
   check(count(bodyBudget)&&count(maxSections)&&typeCaps&&typeof typeCaps==='object'&&!Array.isArray(typeCaps)&&
     (proto===null||Object.getPrototypeOf(proto)===null),'invalid section limits');
   const caps=new Map(Object.entries(typeCaps));
   for(const [type,limit] of caps){token(type);check(count(limit),'invalid type cap')}
   policies.set(actorId,{version,allowed:new Set(tokens(allowed)),prefer:tokens(prefer),bodyBudget,maxSections,caps});
 }
 return policies;
}

export function selectSections(p,topic,provided,policy,{available=3600,newline=false,exclude,order}={}){
 if(!policy||policy.version!==p.version)return [];
 const score=topicScorer(topic),ranked=[],used=new Set(provided),seen=new Set(),counts=new Map(),hits=[];
 let left=policy.bodyBudget;
 for(const row of p.sections){
   if(!policy.allowed.has(row.id))continue;
   const ref={kind:'habitat',actorId:p.id,id:p.id,version:p.version,sectionId:row.id,type:row.type};
   const reject=reason=>{exclude?.({...ref,reason})};
   if(row.factIds.some(id=>used.has(id))){reject('overlap');continue}
   const weight=order ? order.get(row.id) : score(row.text);
   if(!weight){reject('irrelevant');continue}
   ranked.push({row,ref,weight,reject});
 }
 ranked.sort((a,b)=>b.weight-a.weight);
 function consider(candidate){
   const {row,ref,reject}=candidate;
   candidate.done=true;
   if(seen.has(row.text)||row.factIds.some(id=>used.has(id)))return reject('overlap');
   const n=counts.get(row.type)??0;
   if(n>=(policy.caps.get(row.type)??Infinity))return reject('type_cap');
   if(hits.length>=policy.maxSections)return reject('section_cap');
   const text=p.name+' · '+row.text;
   const bodyCost=cost(row.text),materialCost=cost(text)+Number(newline||hits.length>0);
   if(bodyCost>left||materialCost>available)return reject('budget');
   left-=bodyCost;available-=materialCost;
   counts.set(row.type,n+1);seen.add(row.text);
   row.factIds.forEach(id=>used.add(id));
   hits.push({text,ref:{...ref,bodyCost,materialCost,factIds:[...row.factIds],source:JSON.stringify([p.id,p.version,row.id])}});
   return true;
 }
 // Give each preferred type one chance, then return unused slots to relevance order.
 for(const type of policy.prefer){
   for(const c of ranked)if(!c.done&&c.row.type===type&&consider(c))break;
 }
 for(const c of ranked)if(!c.done)consider(c);
 return hits;
}
