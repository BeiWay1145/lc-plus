import {activeNotes,validateNote} from './memory.mjs';
import {identity} from './publication.mjs';
import {locate,digest} from './continuity.mjs';

export const storeKey='lcplus.journal.05';
export function check(ok,message){if(!ok)throw Error(message)}
export function clean(x,max=300){
 check(typeof x==='string'&&x.trim()&&x.length<=max&&!/[\u0000-\u001f\u007f\u2028\u2029<>]|\{\{|\}\}/u.test(x),'请使用非空单行纯文本，不含尖括号和宏');
 return x.trim();
}
export const uid=()=>crypto.randomUUID();
export function branch(c,world){
 const target=identity(c);
 check(target,'未取得可靠的单人聊天身份');
 return {target,world:clean(world,80),root:uid(),id:uid(),parent:null,events:[]};
}
export async function anchor(c,type='normal'){
 const loc=locate(c,type);
 check(identity(c)&&loc,'当前没有可核实的已选回复');
 return {floor:loc.end,slot:c.chat[loc.end].swipe_id,proof:await digest(c,loc)};
}
export async function replay(b,c,type='normal'){
 check(b?.target===identity(c)&&b.target,'聊天身份不匹配');
 const tip=await anchor(c,type),cache=new Map([[tip.floor,tip.proof]]);
 const alive=new Set();
 for(const e of b.events){
   const {floor,slot,proof}=e.source;
   if(e.revoked||floor>tip.floor||c.chat[floor]?.swipe_id!==slot||!e.parents.every(id=>alive.has(id)))continue;
   if(!cache.has(floor))cache.set(floor,await digest(c,{end:floor}));
   if(cache.get(floor)===proof)alive.add(e.id);
 }
 return b.events.filter(e=>alive.has(e.id));
}
export async function record(b,c,text,parents=[],kind='经历'){
 const source=await anchor(c);
 const active=await replay(b,c);
 check(Array.isArray(parents)&&parents.every(id=>active.some(e=>e.id===id)),'依赖来源已失效');
 text=clean(text);
 check(!active.some(e=>e.text===text&&e.source.proof===source.proof&&e.kind===kind),'本轮已经记录过相同内容');
 return {...b,events:[...b.events,{id:uid(),source,kind:clean(kind,24),text,parents:[...new Set(parents)],revoked:false}]};
}
export async function fork(b,c,child){
 const source=await anchor(c),dest=await anchor(child);
 check(b.target===identity(c)&&identity(child)!==b.target&&identity(child)&&source.proof===dest.proof&&
 c.characters[c.characterId].avatar===child.characters[child.characterId].avatar,'新分支来源不匹配');
 const copy=structuredClone(b);
 delete copy.reviews;
 return {...copy,target:identity(child),id:uid(),parent:{id:b.id,source},
   notes:structuredClone(await activeNotes(b,c)),events:structuredClone(await replay(b,c))};
}
export function unpack(raw,c){
 check(typeof raw==='string'&&raw.length<5000000,'文件过大');
 const v=JSON.parse(raw);
 check(v?.format==='lcplus.journal.05'&&v.branch?.target===identity(c)&&v.branch.target,'备份与当前聊天不匹配');
 const b=v.branch;
 const ids=new Set();
 check(Array.isArray(b.events)&&b.events.length<=5000,'记录列表无效');
 const events=b.events.map(e=>{
    const s=e.source;
    check(Number.isSafeInteger(s.floor)&&s.floor>=0&&Number.isSafeInteger(s.slot)&&s.slot>=0&&/^[0-9a-f]{64}$/.test(s.proof),'来源无效');
    const id=clean(e.id,80);
    check(!ids.has(id)&&Array.isArray(e.parents)&&e.parents.every(x=>ids.has(x))&&typeof e.revoked==='boolean','记录重复或依赖错误');
    ids.add(id);
    return {id,source:{floor:s.floor,slot:s.slot,proof:s.proof},parents:e.parents,text:clean(e.text),kind:clean(e.kind,24),revoked:e.revoked};
 });
 const notes=(b.notes??[]).map(row=>{
   const n=validateNote(row,events);
   check(!ids.has(n.id),'记录 ID 重复');ids.add(n.id);return n;
 });
 const stars=(b.stars??[]).map(x=>clean(x,80));
 let parent=null;
 if(b.parent){
   const {floor,slot,proof}=b.parent.source;
   check(Number.isSafeInteger(floor)&&floor>=0&&Number.isSafeInteger(slot)&&slot>=0&&/^[0-9a-f]{64}$/.test(proof),'父分支来源无效');
   parent={id:clean(b.parent.id,80),source:{floor,slot,proof}};
 }
 return {target:b.target,id:clean(b.id,80),world:clean(b.world,80),root:clean(b.root,80),parent,events,...(b.notes?{notes}:{}),...(b.stars?{stars}:{})};
}
export function openStore(){
 const raw=localStorage.getItem(storeKey);
 const db=raw===null?{branches:[],profiles:[]}:JSON.parse(raw);
 check(Array.isArray(db.branches)&&Array.isArray(db.profiles),'本地资料无法读取');
 return {db,raw};
}
export async function saveStore(raw,db,valid){
 await navigator.locks.request(storeKey,()=>{
   check(valid()&&localStorage.getItem(storeKey)===raw,'聊天或资料已变化，请关闭后重新打开');
   localStorage.setItem(storeKey,JSON.stringify(db));
 });
}
