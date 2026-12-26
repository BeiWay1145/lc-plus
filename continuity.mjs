import {project,identity,resolvePublished} from './publication.mjs';

export const trackKey='lcplus.testbed.continuity.04';
const requireValue=(ok,message)=>{if(!ok)throw Error(message)};
const uuid=()=>crypto.randomUUID();
export function catalog(book){
    const ids=new Set();
    return book.places.filter(p=>p.state==='open'&&p.facts.some(f=>f.owner==='LCP')).map(place=>{
        requireValue(!ids.has(place.id),'地点 ID 重复');
        ids.add(place.id);
        return project({worldId:book.worldId,name:book.name,place}).place;
    });
}

// A cheap locator is only a lookup hint. Confirm selected history separately before use.
export function locate(c,type='normal'){
    const chat=c.chat;
    let end=chat.length-1;
    while(end>=0&&chat[end].is_system)end--;
    if(['swipe','regenerate'].includes(type)&&end>=0&&!chat[end].is_user)end--;
    while(end>=0&&(chat[end].is_system||chat[end].is_user))end--;
    const m=chat[end];
    if(!m||!Number.isSafeInteger(m.swipe_id)||m.swipe_id<0||m.swipes?.[m.swipe_id]!==m.mes||!m.send_date)return null;
    const key=JSON.stringify([end,m.swipe_id,m.send_date]);
    return {key,end};
}
export async function digest(c,loc){
    const rows=c.chat.slice(0,loc.end+1).map(m=>[
        !!m.is_user,!!m.is_system,m.name,m.send_date,m.swipe_id??null,m.mes
    ]);
    const bytes=new TextEncoder().encode(JSON.stringify(rows));
    const hash=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
}
export function beginTrack(c,book){
    const target=identity(c),places=catalog(book);
    requireValue(target&&places.length,'聊天身份不明或没有可用的公开地点');
    return {target,worldId:book.worldId,name:book.name,places,saveId:uuid(),branchId:uuid(),
        epoch:uuid(),rows:[]};
}
export function forkTrack(track,target,source){
    requireValue(target&&target!==track.target&&track.rows.includes(source),'分支来源不明');
    const chain=[];
    for(let r=source;r;r=track.rows.find(x=>x.id===r.parent)){
        requireValue(!chain.includes(r),'循环依赖');
        chain.push(r);
    }
    return {...track,target,branchId:uuid(),epoch:uuid(),rows:chain.reverse()};
}

export function commit(track,loc,proof,prior,{actor,place,slot,text,mode='keep'}){
    requireValue(loc&&proof&&(!prior||track.rows.includes(prior)),'来源无效');
    const room=track.places.find(p=>p.id===place);
    requireValue(room&&typeof actor==='string'&&actor.trim()===actor&&actor.length>0&&actor.length<=64,'人物或地点无效');
    const state=structuredClone(prior?.state||{positions:[],overrides:[]});
    const pos=state.positions.find(x=>x.actor===actor);
    const previous=prior?.actor===actor?pos?.place??null:null;
    if(pos)pos.place=place;
    else state.positions.push({actor,place});
    let changed=null;
    const id=uuid();
    if(mode!=='keep'){
        const base=room.facts.find(f=>f.id===slot);
        requireValue(base&&['replace','conflict','reset'].includes(mode),'未知槽位或操作');
        const old=state.overrides.find(x=>x.place===place&&x.slot===slot);
        const prevText=old?old.text:base.text;
        const next=mode==='conflict'?null:mode==='reset'?base.text:text;
        if(next!==null)project({worldId:track.worldId,name:track.name,place:{...room,facts:[{...base,text:next}]}});
        state.overrides=state.overrides.filter(x=>x.place!==place||x.slot!==slot);
        state.overrides.push({place,slot,text:next,source:'event:'+id});
        if(previous===place&&next!==null&&prevText!==null&&prevText!==next)changed=slot;
    }
    const row={key:loc.key,end:loc.end,id,proof,parent:prior?.id??null,actor,place,previous,changed,state};
    // Superseding one revision invalidates only its descendants, never sibling candidates.
    const dead=new Set(track.rows.filter(x=>x.key===loc.key).map(x=>x.id));
    for(const x of track.rows)if(dead.has(x.parent))dead.add(x.id);
    return {...track,epoch:uuid(),rows:[...track.rows.filter(x=>!dead.has(x.id)),row]};
}
export function resolveTrack(track,c,generation,type){
    if(!track||track.target!==identity(c))return null;
    const loc=locate(c,type);
    const row=track.rows.find(x=>x.key===loc?.key);
    if(!row)return null;
    const place=track.places.find(x=>x.id===row.place);
    if(!place||row.state.positions.find(x=>x.actor===row.actor)?.place!==place.id)return null;
    const facts=place.facts.flatMap(f=>{
        const update=row.state.overrides.find(x=>x.place===place.id&&x.slot===f.id);
        return !update?[f]:update.text===null?[]:[{...f,text:update.text,source:update.source}];
    });
    if(!facts.length)return null;
    const data={worldId:track.worldId,name:track.name,place:{...place,facts}};
    const result=resolvePublished({...track,history:[{id:row.id,data}]},c,generation);
    if(!result)return null;
    result.scope.candidateId=result.view.pack.candidate=result.view.turn.candidate=row.id;
    result.scope.viewerId=row.actor;
    result.view.turn.previous=row.previous;
    for(const f of result.view.pack.places[0].facts)f.changed=f.id===row.changed;
    return {...result,loc,proof:row.proof};
}
