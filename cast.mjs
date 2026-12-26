import {anchor,check,openStore} from './journal.mjs';
import {profilesFor} from './habitat.mjs';
import {activeNotes} from './memory.mjs';
import {material,complete} from './guidance.mjs';
import {html} from './book.mjs';

import {instruction,parseAdvice} from './acting.mjs';
export function createCast(guidance){
 let pending;
 function cancel(){pending?.abort();pending=null}
 return {name:'多人同场',cancel,leave:cancel,async render({db,b,c,src,content,$,click,valid,raw}){
   const people=profilesFor(db,b),notes=await activeNotes(b,c);
   if(!valid()||!content.isConnected)return;
   content.innerHTML=`<h2>本轮出场人物</h2>
   <p>选择一至四人。各自只读取本人对玩家的公开亲历和公开生境。话题用于本地检索，不发送聊天原文。</p>
   <div class="row">${people.map((p,i)=>`<label><input type="checkbox" id="cast${i}"> ${html(p.name)} · ${html(p.id)}</label>`).join('')||'请先建立人物生境'}</div>
   <div class="row"><label class="grow">话题（留空从已选回复匹配）<input id="cast-topic" maxlength="120"></label><button id="cast-preview">逐人核对</button></div>
   <div id="views"></div>
   <label>独立模型地址 · 完整 Chat Completions URL<input id="cast-url"></label>
   <div class="row"><label>模型<input id="cast-model"></label><label>临时密钥<input id="cast-key" type="password" autocomplete="off"></label></div>
   <div class="row"><button id="cast-call">依次发送各自资料</button><button id="cast-stop">取消</button></div>
   <h2>共同正文的公开指导</h2><p>正文模型能看到所有已确认的表演提示及原聊天历史。请勿加入真正需要保密的内容。</p>
   <div id="cast-result" class="note"></div><div id="cast-status" role="status">未启用</div>
   <button id="cast-approve" class="primary">确认下一次正文</button> <button id="cast-clear">停用指导</button>`;
   let rows=[],result='';
   const current=()=>valid()&&content.isConnected&&openStore().raw===raw;
   const status=t=>$('cast-status').textContent=t;
   function show(texts){
     const blocks=texts.filter(Boolean);
     result=blocks.length?'以下每段只属于标注人物。分开演绎，不互通知识，不以对白泄露个人信息。本轮只写有依据的动作、心思和简短应答。不得补造更具体的位置、数字、既往行为、工作进度或核验结论。没有依据就停在当下动作，不为回答问题编造背景。\n\n'+blocks.join('\n\n'):'';
     $('cast-result').textContent=result||'没有可确认的指导';
   }
   function reset(){
     cancel();guidance.clear();rows=[];show([]);$('views').replaceChildren();status('未启用');
   }
   people.forEach((_,i)=>$('cast'+i).onchange=reset);
   $('cast-topic').oninput=reset;click('cast-clear',reset);
   click('cast-preview',()=>{
     reset();check(current(),'来源已过期');
     const selected=people.filter((_,i)=>$('cast'+i).checked);
     check(selected.length&&selected.length<=4&&new Set(selected.map(p=>p.name)).size===selected.length,'请选一至四名显示名不同的人物');
     const topic=$('cast-topic').value.trim()||c.chat[src.floor].mes;
     rows=selected.map(person=>({person,m:material(person,{id:'@player',name:'玩家'},notes,topic)}));
     $('views').innerHTML=rows.map(({person,m},i)=>`<div class="item"><b>${html(person.name)}</b>
       <div class="note" id="view${i}">${html(m?.text||'无可公开取材')}</div><small>${m?.conflicts?'未决主题 '+m.conflicts+' 项，已排除。':''}${html(m?.refs.join(' / '))}</small></div>`).join('');
     show(rows.map(x=>x.m?.text));status('已预览，可直接确认本地资料');
   });
   click('cast-stop',()=>{cancel();show(rows.map(x=>x.m?.text));status('已取消，恢复本地预览')});
   click('cast-call',async()=>{
     check(current()&&rows.some(x=>x.m&&!x.m.locked),'请先预览可用资料');
     if(pending)return;
     const ctrl=pending=new AbortController();
     const endpoint=$('cast-url').value,model=$('cast-model').value,key=$('cast-key').value;
     $('cast-key').value='';guidance.clear();show([]);
     const out=[];let failed=0;
     try{
       for(const [i,{person,m}] of rows.entries()){
         if(!current()||pending!==ctrl)return;
         if(!m||m.locked){out.push(m?.text);continue}
         status('分析 '+(i+1)+' / '+rows.length);
         try{
           const signal=AbortSignal.any([ctrl.signal,AbortSignal.timeout(45000)]);
           const text=await complete({endpoint,model,key,text:m.text,signal},instruction);
           if(text?.trim()!=='NONE'){
             const parsed=parseAdvice(text,m.text,180);
             check(!parsed.reason,'无效建议');
             out.push(person.name+' → 玩家\n'+parsed.text);
           }
         }catch{failed++;out.push(m.text)}
       }
       if(!current()||pending!==ctrl)return;
       show(out);status(failed?'有 '+failed+' 人调用失败，已使用本地资料':'已完成，请逐人复核');
     }finally{if(pending===ctrl)pending=null}
   });
   click('cast-approve',async()=>{
     const expected=result;
     check(expected&&current()&&!pending&&(await anchor(c)).proof===src.proof&&current()&&result===expected,'请先确认来源和有效指导');
     guidance.approve(b.target,src.proof,raw,result);status('已启用 · 等待下一次正文');
   });
 }};
}
