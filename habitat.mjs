import {check,clean} from './journal.mjs';
import {html,download} from './book.mjs';

function prose(s,field='生境正文'){
 if(typeof s==='string'){
   const bad=s.split(/\r?\n/).findIndex(line=>/[<>\x60]|\{\{|\}\}/u.test(line));
   check(bad<0,field+'第 '+(bad+1)+' 行含标签、反引号或宏，请人工确认公开范围并改为纯文本');
 }
 check(typeof s==='string'&&s.length<=60000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]|\{\{|\}\}/u.test(s),'正文限六万字符，不含宏、控制字符或尖括号');
 return s.trim();
}
export function profile(world,data){
 const id=clean(data.id,80);
 check(id!=='@player'&&!/\s/.test(id),'ID 不能有空格');
 const body=prose(data.body);
 check(body,'请填写生境');
 return {world:clean(world,80),id,name:clean(data.name,60),body,example:prose(data.example??'','演绎示例'),
    baseline:data.baseline?clean(data.baseline,160):'',version:crypto.randomUUID()};
}
export function topicScorer(topic){
 const q=String(topic??'').slice(0,2000).toLowerCase().trim();
 const keys=new Set(q.match(/[a-z0-9_-]+|[\p{Script=Han}]/gu)||[]);
 const terms=[...keys].filter(x=>x.length>1||q.length===1);
 for(const word of q.match(/[\p{Script=Han}]+/gu)||[])for(let j=0;j<word.length-1;j++)terms.push(word.slice(j,j+2));
 const unique=[...new Set(terms)].filter(k=>!/^(的人|的是|了的|一个|那个|这个|一下|着的|他的|她的|他们|她们|什么|怎么|个人|有的|里的|的那|的这)$/.test(k)).slice(0,100);
 return text=>{
   const line=text.toLowerCase();
   return unique.reduce((n,k)=>n+Number(line.includes(k)),0);
 };
}
export function retrieve(p,topic,budget=260){
 if(!p||!Number.isInteger(budget)||budget<1)return [];
 const score=topicScorer(topic);
 const parts=p.body.split(/\n+/).flatMap((line,n)=>line.trim().match(/.{1,220}/gu)?.map((text,i)=>({
   text,source:p.id+'@'+p.version+':'+(n+1)+'.'+(i+1),
   score:score(text)
 }))||[]);
 const seen=new Set(),out=[];
 for(const item of parts.filter(x=>x.score).sort((a,b)=>b.score-a.score)){
   if(!budget||out.length===2)break;
   if(seen.has(item.text))continue;
   seen.add(item.text);
   const text=Array.from(item.text).slice(0,budget).join('');
   out.push({text,source:item.source});budget-=Array.from(text).length;
 }
 return out;
}
export function profilesFor(db,b){return db.profiles.filter(p=>p.world===b.world)}
export const habitat={name:'人物生境',render({db,b,content,$,click,guard,feedback,save}){
 const people=profilesFor(db,b);
 content.innerHTML=`<div class="row"><h2 class="grow">人物生境</h2><button id="new-actor">新建</button><button id="export-actors">导出本世界</button></div>
 <div id="profiles">${people.map((p,i)=>`<div class="item row"><b class="grow">${html(p.name)} · ${html(p.id)}</b><small>${p.body.length} 字符</small><button id="load${i}">编辑</button><button id="star${i}">${b.stars?.includes(p.id)?'取消关注':'关注'}</button><button id="drop${i}">移除</button></div>`).join('')}</div>
 <label>导入公开生境包（同世界，不覆盖重名 ID）<input id="actors-file" type="file" accept=".json"></label>
 <div class="row"><label class="grow">人物 ID<input id="actor-id" maxlength="80"></label><label class="grow">显示名<input id="actor-name" maxlength="60"></label></div>
 <label>基线出处及版本（可空）<input id="baseline"></label>
 <label>生境正文 · 仅填写可公开演绎的资料<textarea id="habitat" rows="5" maxlength="60000"></textarea></label>
 <label>演绎示例 · 仅供编辑时参考，不参与取材<textarea id="example" rows="2"></textarea></label>
 <button class="primary" id="actor-save">保存人物</button>
 <label>话题试取材 · 仅检索已保存段落<input id="topic" placeholder="例如 夜班、修钟"></label>
 <button id="retrieve">取材预览</button><div id="excerpt" class="note">选择人物，按话题筛选最多两段。</div>`;
 let chosen;
 function fill(p){
   chosen=p;
   $('actor-id').value=p?.id||'';$('actor-id').readOnly=!!p;
   $('actor-name').value=p?.name||'';$('baseline').value=p?.baseline||'';
   $('habitat').value=p?.body||'';$('example').value=p?.example||'';
   $('excerpt').textContent='按话题筛选最多两段 · '+(p?.name||'未保存');
 }
 fill(people.find(p=>p.id===b.lastActor)||people[0]);
 click('new-actor',()=>fill(null));
 people.forEach((p,i)=>{
    click('load'+i,()=>fill(p));
    click('star'+i,()=>{const stars=new Set(b.stars);if(!stars.delete(p.id))stars.add(p.id);return save({...b,stars:[...stars]})});
    click('drop'+i,()=>{
       check(!db.branches.some(x=>x.world===b.world&&(x.notes||[]).some(y=>[y.from,y.to].includes(p.id))),'已有关系记录引用此人，不能移除');
       if(confirm('移除本世界该人物的生境？')){db.profiles=db.profiles.filter(x=>x!==p);return save(b)}
    });
 });
 click('actor-save',()=>{
   const next=profile(b.world,{id:$('actor-id').value,name:$('actor-name').value,baseline:$('baseline').value,body:$('habitat').value,example:$('example').value});
   check(chosen?chosen.id===next.id:!people.some(p=>p.id===next.id),'ID 重复或被修改');
   db.profiles=db.profiles.filter(p=>p!==chosen).concat(next);return save({...b,lastActor:next.id});
 });
 click('retrieve',()=>{
    const hits=retrieve(chosen,$('topic').value);
    $('excerpt').textContent=hits.map(x=>x.text+'\n来源　'+x.source).join('\n\n')||'无相关段落';
 });
 click('export-actors',()=>download('LCPlus-profiles.json',{format:'lcplus.profiles.06',world:b.world,people}));
 $('actors-file').onchange=guard(async()=>{
    const f=$('actors-file').files[0];if(!f)return;
    check(f.size<=5000000,'文件过大');
    const pkg=JSON.parse(await f.text());
    check(pkg.format==='lcplus.profiles.06'&&pkg.world===b.world&&Array.isArray(pkg.people),'世界或格式不匹配');
    const added=pkg.people.map(p=>profile(b.world,p));
    const all=people.concat(added);check(new Set(all.map(p=>p.id)).size===all.length,'人物 ID 重复');
    if(confirm('导入 '+added.length+' 份生境？')){db.profiles.push(...added);await save(b)}
 });
}};
