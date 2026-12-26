import {check,clean,uid,replay,anchor} from './journal.mjs';
import {profilesFor} from './habitat.mjs';
import {html} from './book.mjs';

import {knowledge} from './knowledge.mjs';
const kinds={relation:'关系变化',memory:'主观记忆',growth:'成长',boundary:'拒绝与边界'};
const modes={witness:'亲历',reported:'转述',guess:'猜测'};
const options=o=>Object.entries(o).map(([v,t])=>`<option value="${html(v)}">${html(t)}</option>`).join('');
export async function addNote(b,c,people,data){
 const events=await replay(b,c);
 const parents=[...new Set(data.parents)];
 const source=await anchor(c);
 const n=validateNote({...data,id:uid(),source,parents,revoked:false},events);
 check(people.some(p=>p.id===n.from)&&(n.to==='@player'||people.some(p=>p.id===n.to)),'请选择有效人物');
 const notes=b.notes||[];
 check(!notes.some(x=>!x.revoked&&['from','to','text','kind','mode','visibility'].every(k=>x[k]===n[k])&&x.slot===n.slot&&x.replace===n.replace&&x.source.proof===source.proof&&x.parents.join()===parents.join()),'已有相同记录');
 return {...b,notes:[...notes,n]};
}
export function validateNote(n,events){
 const {floor,slot,proof}=n.source;
 check(Number.isSafeInteger(floor)&&floor>=0&&Number.isSafeInteger(slot)&&slot>=0&&/^[0-9a-f]{64}$/.test(proof),'记忆来源无效');
 const {mode,kind,visibility,revoked,turning}=n;
 const topic=n.slot?clean(n.slot,48):'';
 check(n.replace===undefined||typeof n.replace==='boolean','更正标识无效');
 check(!n.replace||(topic&&mode==='witness'&&kind!=='boundary'&&visibility==='public'),'更正需指定主题和公开亲历，不能替代拒绝边界');
 check(Object.hasOwn(modes,mode)&&Object.hasOwn(kinds,kind)&&['public','private'].includes(visibility)&&typeof revoked==='boolean'&&typeof turning==='boolean','记录属性无效');
 const from=clean(n.from,80),to=clean(n.to,80);
 check(from!=='@player'&&from!==to,'请指定不同的观察者与对象');
 check(Array.isArray(n.parents)&&n.parents.length&&n.parents.every(id=>events.some(e=>e.id===id&&e.source.floor<=floor)),'请选择有效经历');
 const proofs=new Set(events.filter(e=>n.parents.includes(e.id)).map(e=>e.source.proof));
 check(kind!=='growth'||turning||proofs.size>=2,'成长需跨楼经历，或明确指定转折点');
 check(kind!=='boundary'||mode==='witness','边界需有直接依据');
 return {...(topic?{slot:topic,replace:!!n.replace}:{}),id:clean(n.id,80),source:{floor,slot,proof},parents:[...new Set(n.parents)],from,to,kind,mode,visibility,revoked,turning,text:clean(n.text,180)};
}
export async function activeNotes(b,c,type='normal'){
 const rows=await replay({...b,events:b.events.concat(b.notes||[])},c,type);
 const ids=new Set(rows.map(r=>r.id));
 return (b.notes||[]).filter(n=>ids.has(n.id));
}
export const memory={name:'记忆与成长',async render({db,b,c,active,content,$,click,save,valid}){
 const people=profilesFor(db,b);
 const live=await activeNotes(b,c);
 if(!valid()||!content.isConnected)return;
 const names=new Map(people.map(p=>[p.id,p.name]));
 const actors=options(Object.fromEntries(names));
 names.set('@player','玩家');
 content.innerHTML=`<h2>有方向的记录</h2><p>仅记录观察者自己的理解。反向关系需另记，拒绝优先于关系推断。</p>
 <div class="row"><label>观察者<select id="from">${actors}</select></label> → <label>对象<select id="to"><option value="@player">玩家</option>${actors}</select></label>
 <label>类型<select id="kind">${options(kinds)}</select></label><label>依据<select id="mode">${options(modes)}</select></label></div>
 <label>来源经历（可多选）<select multiple id="evidence">${active.map((e,i)=>`<option ${i?'':'selected'} value="${html(e.id)}">#${e.source.floor} ${html(e.text)}</option>`).join('')}</select></label>
 <div class="row"><label class="grow">同一事项的主题（可空）<input id="slot" maxlength="48" placeholder="例如 钥匙的去向"></label>
 <label><input id="replace-slot" type="checkbox">已核实，更正此前同主题记录</label></div>
 <small>同一方向、同一主题的公开亲历出现不同说法时暂停取材。独立变化请分开记录或留空。</small>
 <label>记录<input id="note" maxlength="180"></label><div class="row"><select id="visibility"><option value="public">玩家已知</option><option value="private">仅作者可见</option></select>
 <label><input type="checkbox" id="turning">明确转折点</label><button class="primary" id="add-note">记录</button></div>
 <p>${!people.length?'请先创建人物生境。':''}${!active.length?'请先添加有效经历。':''}</p>
 <button id="author">查看作者记录</button><div id="notes"></div>`;
 click('add-note',async()=>save(await addNote(b,c,people,{
   ...Object.fromEntries(['from','to','kind','mode','visibility'].map(k=>[k,$(k).value])),
   slot:$('slot').value.trim(),replace:$('replace-slot').checked,text:$('note').value,turning:$('turning').checked,parents:Array.from($('evidence').selectedOptions,o=>o.value)
 })));
 let author=false;
 function show(){
   const byPair=new Map();
   function label(n){
     if(!n.slot)return '';
     const key=JSON.stringify([n.from,n.to]);
     if(!byPair.has(key))byPair.set(key,knowledge(live,n.from,n.to).states);
     return ' · '+html(n.slot)+' · '+(byPair.get(key).get(n.id)||'不参与主题裁决');
   }
   const list=live.filter(n=>author||n.visibility==='public');
   $('notes').innerHTML=list.map((n,i)=>`<div class="item"><small>#${n.source.floor} · ${kinds[n.kind]} · ${modes[n.mode]}${label(n)} ${n.visibility==='private'?'· 仅作者':''}</small>
   <p>${html(names.get(n.from)||n.from)} → ${html(names.get(n.to)||n.to)}　${html(n.text)}</p><button id="undo-note${i}">撤销</button></div>`).join('')||'暂无有效记录';
   list.forEach((n,i)=>click('undo-note'+i,()=>save({...b,notes:b.notes.map(x=>x===n?{...x,revoked:true}:x)})));
 }
 click('author',()=>{author=!author;$('author').textContent=author?'返回玩家视图':'查看作者记录';show()});show();
}};
