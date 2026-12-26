import {compileOwners} from './scene-v02.mjs';

const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const clean=(s,max=100)=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=max&&!/[\x00-\x1f\x7f<>\u2028\u2029]|\{\{|\}\}/u.test(s);
const key=s=>clean(s)&&!/\s/u.test(s);
const uuid=()=>crypto.randomUUID();
export const storageKey='lcplus.testbed.publication.1';
export function identity(c){
    const card=c.characters?.[c.characterId];
    const signature=[card?.avatar,c.chatId,c.chatMetadata?.integrity];
    return c.groupId==null && signature.every(x=>typeof x==='string'&&x.trim())?
        JSON.stringify(signature):null;
}

// Publish only the reviewed, public projection. Never take preview flags or draft extras.
export function project(draft){
    const {worldId,name,place:p}=draft;
    check(key(worldId)&&clean(name,80),'世界或档案集名称无效');
    check(key(p?.id)&&clean(p.name,60)&&p.state==='open'&&Array.isArray(p.facts),'请选择已开放的场景');
    const seen=new Set(),facts=[];
    for(const f of p.facts){
        check(key(f?.id)&&!seen.has(f.id),'事实槽 ID 无效或重复');
        seen.add(f.id);
        if(f.owner!=='LCP')continue;
        check(f.visibility==='public'&&f.status==='confirmed'&&clean(f.text)&&key(f.tag)&&clean(f.source,160),
            '仅允许有来源的公开、已确认事实');
        const {id,tag,text,source,visibility,status,owner}=f;
        facts.push({id,tag,text,source,visibility,status,owner});
    }
    check(facts.length,'当前地点没有归属 LCP 的公开事实');
    return {worldId,name,place:{id:p.id,name:p.name,state:'open',facts}};
}
export function nextBinding(previous,target,action,draft){
    check(target,'缺少可验证的单人聊天身份');
    check(!previous||previous.target===target,'聊天身份不一致');
    if(action==='unbind')return null;
    check(['publish','rollback'].includes(action),'未知操作');
    const history=previous?.history.slice()||[];
    if(action==='rollback'){
        check(history.length>1,'没有可回退版本');
        history.pop();
    }else{
        const data=project(draft);
        check(!previous||previous.worldId===data.worldId,'跨世界发布前须先解除原绑定');
        check(JSON.stringify(data)!==JSON.stringify(history.at(-1)?.data),'当前内容与已发布版本相同');
        history.push({id:uuid(),data});
    }
    return {target,worldId:history.at(-1).data.worldId,saveId:previous?.saveId||uuid(),
        branchId:previous?.branchId||uuid(),epoch:uuid(),history:history.slice(-10)};
}
const terms={space:/观察|打量|周围|四周|环顾|环境|布局|房间|look around/i,
    lighting:/灯|光线|光照|明暗|亮度/,sound:/听|声音|声响|动静/,air:/气味|闻|味道/,object:/物件|物品|摆设/,weather:/天气|气温/};
export function resolvePublished(binding,c,generation){
    if(!binding||binding.target!==identity(c)||!key(binding.saveId)||!key(binding.branchId)||!key(binding.epoch))return null;
    const release=binding.history.at(-1);
    const {worldId,place}=project(release.data);
    if(worldId!==binding.worldId||!key(release.id))return null;
    const messages=c.chat.filter(m=>!m.is_system);
    const last=messages.findLast(m=>m.is_user);
    if(!last||typeof last.mes!=='string')return null;
    const text=last.mes;
    const explicit=new Set([...text.matchAll(/#([^\s，。！？,;]+)/gu)].map(m=>m[1]));
    const tags=[...new Set(place.facts.map(f=>f.tag))].filter(t=>explicit.has(t)||
        (Object.hasOwn(terms,t)&&terms[t].test(text)));
    // Manual static source key. Never claim to identify a selected story candidate.
    const scope={worldId,saveId:binding.saveId,branchId:binding.branchId,revisionId:binding.epoch+'/'+generation,
        candidateId:'manual/'+release.id,viewerId:'public'};
    const ids={world:worldId,branch:scope.branchId,candidate:scope.candidateId};
    return {chatId:c.chatId,scope,owns:compileOwners(place.facts.map(f=>[worldId,place.id,f.id,f.owner])),
        view:{schemaVersion:'0.2',scope,pack:{...ids,places:[place]},
            turn:{...ids,place:place.id,previous:null,tags}}};
}
