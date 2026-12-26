import {identity} from './publication.mjs';
import {anchor,check,clean,openStore} from './journal.mjs';
import {retrieve,profilesFor} from './habitat.mjs';
import {activeNotes} from './memory.mjs';
import {html} from './book.mjs';

import {knowledge} from './knowledge.mjs';
export function material(person,other,notes,topic){
 const {limits,known,conflicts}=knowledge(notes,person.id,other.id);
 // A private boundary suppresses the request without disclosing its contents.
 if(limits.some(n=>n.visibility!=='public'))return null;
 const selected=limits.length?limits:known.slice(-6);
 const hits=limits.length?[]:retrieve(person,topic,200);
 if(!hits.length&&!selected.length)return null;
 // Prefer recent notes but never cut a statement in half.
 if(!limits.length){
   let room=635-Array.from(person.name+other.name+hits.map(h=>h.text).join('')).length-hits.length;
   for(let i=selected.length-1;i>=0;i--){
     room-=Array.from(selected[i].text).length+7;
     if(room<0){selected.splice(0,i+1);break}
   }
 }
 const lines=[...hits.map(h=>h.text),...selected.map(n=>(limits.length?'必须尊重的边界：':'当事人视角：')+n.text)];
 const text=person.name+' → '+other.name+'\n'+lines.join('\n');
 if(Array.from(text).length>640)return null;
 return {text,conflicts,locked:!!limits.length,refs:[...hits.map(h=>h.source),...selected.map(n=>n.id)]};
}

export async function complete({endpoint,model,key,text,signal},instruction,maxTokens=2048){
 check(globalThis.LCPlus?.effectiveSettings?.().remote!==false,'当前设置禁止外发');
 signal?.throwIfAborted();
 const url=new URL(endpoint);
 check(!url.username&&!url.password&&!url.search&&!url.hash&&
   (url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)),'请填写 HTTPS 或本机完整接口地址');
 const response=await fetch(url,{method:'POST',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',signal,
   headers:{'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})},
   body:JSON.stringify({model:clean(model,120),stream:false,max_tokens:maxTokens,messages:[
    {role:'system',content:instruction},
    {role:'user',content:text}
   ]})});
 check(response.ok,'服务不可用');
 const choice=(await response.json())?.choices?.[0];
 check(!choice?.finish_reason||choice.finish_reason==='stop','返回格式无效');
 const value=choice?.message?.content;
 signal?.throwIfAborted();
 return value;
}
import {instruction,parseAdvice,frameAdvice} from './acting.mjs';
export {normalizeGuide} from './acting.mjs';
export async function suggest(options){
 const value=await complete(options,instruction);
 check(typeof value==='string'&&!/^NONE\b.+/i.test(value.trim()),'返回格式无效');
 if(value.trim()==='NONE')return '';
 const parsed=parseAdvice(value,options.text,180);
 check(!parsed.reason,parsed.reason==='copy_risk'?'建议重复素材':parsed.reason==='scripted_dialogue'?'建议含预写对白':parsed.reason==='too_long'?'建议过长':'建议格式无效');
 return parsed.text;
}

export function createGuidance(get,version){
 let approved,off,host,pending;
 function cancel(){pending?.abort();pending=null}
 function clear(){cancel();approved=null}
 async function process(ctx,signal){
   const a=approved,stamp=version(),c=get();
   if(!a||signal?.aborted||!ctx?.requestId||ctx.chatId!==c.chatId||!['normal','swipe','regenerate'].includes(ctx.generationType))return;
   try{
     const src=await anchor(c,ctx.generationType);
     if(signal?.aborted||approved!==a||stamp!==version()||identity(get())!==a.target||
        src.proof!==a.proof||openStore().raw!==a.raw)return;
     if(a.request||globalThis.LCPlus?.effectiveSettings?.().guidance===false||a.validate&&!a.validate())return;
     a.request=ctx.requestId;
     return {append:frameAdvice(a.text)};
   }catch{return}
 }
 function ready(){
   const lc=host?.LoreCodex;
   if(off||lc?.apiVersion!==1||!lc.capabilities?.includes('append')||!lc.capabilities.includes('runOnEmpty'))return;
   off=lc.registerProcessor({id:'lc-plus-guidance',label:'LC Plus · 表演指导',priority:120,runOnEmpty:true,
     timeoutMs:800,...(lc.capabilities.includes('inheritOnQuiet')?{inheritOnQuiet:false}:{}),process});
 }
 function attach(win){host=win;host.addEventListener('lorecodex:ready',ready);ready()}
 function disconnect(){clear();host?.removeEventListener('lorecodex:ready',ready);host=null;off?.();off=null}
 const plugin={leave:cancel,name:'表演指导',render({db,b,c,src,content,$,click,valid,raw}){
   const people=profilesFor(db,b).sort((x,y)=>Number(!!b.stars?.includes(y.id))-Number(!!b.stars?.includes(x.id)));
   const options=people.map((p,i)=>`<option value="${i}">${html(p.name)}</option>`).join('');
   const status=approved?.target===b.target&&approved.raw===raw&&approved.proof===src.proof&&!approved.request?'已启用 · 等待下一次正文':'未启用';
   content.innerHTML=`<div class="row"><h2 class="grow">下一次正文</h2><button id="guide-clear">停用</button></div>
   <div id="guide-status" role="status">${status}</div>
   <div class="row"><label>人物<select id="guide-person">${options}</select></label><label>面向<select id="guide-other"><option value="-1">玩家</option>${options}</select></label>
   <label class="grow">话题（留空按已选回复匹配）<input id="guide-topic" maxlength="120"></label><button id="guide-preview">预览取材</button></div>
   <label><input type="checkbox" id="guide-last">另附已选回复开头最多 200 字给独立模型（请先核对是否可公开）</label>
   <div id="guide-input" class="note">仅选取公开生境与当事人已知的公开亲历记录。</div><small id="guide-refs"></small>
   <details><summary>可选 · 独立模型润色</summary>
   <p>点击调用会把上方取材和固定任务说明发送到指定服务。请确认服务可信。密钥仅供本次输入。</p>
   <label>完整 Chat Completions 地址<input id="guide-url" placeholder="https://…/v1/chat/completions"></label>
   <div class="row"><label>模型<input id="guide-model"></label><label>密钥（可空）<input type="password" autocomplete="off" id="guide-key"></label></div>
   <label>等待上限<select id="guide-time"><option value="12">12 秒</option><option value="45">45 秒</option></select></label><button id="guide-call">发送预览资料</button><button id="guide-stop">取消调用</button></details>
   <label><input id="guide-only" type="checkbox">仅使用演绎建议（无有效建议时不带入本地原料，须先勾选再调用）</label>
   <h2>待确认的指导</h2><div class="note" id="guide-result">尚未取材</div>
   <button class="primary" id="guide-approve">确认用于下一次正文</button><p>刷新或切换聊天后停用。旧版 LC 的静默请求有可能继承正文，请避免并发生成。</p>`;
   let draft,result,seq=0,advised=false;
   const panel=$('guide-status');
   const current=()=>valid()&&panel.isConnected&&openStore().raw===raw;
   const report=t=>panel.textContent=t;
   const display=(t,remote=false)=>{advised=remote;result=t;$('guide-result').textContent=t||'无变化，不注入'};
   function reset(){
     seq++;clear();draft=null;display('');report('未启用');
     $('guide-input').textContent='请重新预览';$('guide-refs').textContent='';
   }
   for(const id of ['guide-person','guide-other','guide-topic','guide-last'])$(id).oninput=reset;
   $('guide-only').onchange=()=>{clear();report('请重新核对或发送预览资料')};
   click('guide-clear',reset);
   click('guide-preview',async()=>{
     reset();const ticket=seq;
     const p=people[$('guide-person').value],o=people[$('guide-other').value]||{id:'@player',name:'玩家'};
     check(p&&p!==o,'请选择不同人物，或先创建人物生境');
     const m=material(p,o,await activeNotes(b,c),$('guide-topic').value.trim()||c.chat[src.floor].mes);
     if(!current()||ticket!==seq)return;
     draft=m;
     if(m){
       const excerpt=$('guide-last').checked&&!m.locked?Array.from(c.chat[src.floor].mes).slice(0,200).join(''):'';
       m.input=m.text+(excerpt?'\n已选正文节选（仅作参考）：'+excerpt:'');
     }
     $('guide-input').textContent=m?.input||'无可用资料';
     $('guide-refs').textContent=m?'依据 · '+m.refs.join(' / '):'';
     display(m?.text||'');
   });
   click('guide-call',async()=>{
     check(current()&&draft&&!draft.locked,'请先预览有效资料。边界仅使用本地原文');
     if(pending)return;
     approved=null;const ctrl=pending=new AbortController(),ticket=++seq;
     const timer=setTimeout(()=>ctrl.abort(),Number($('guide-time').value)*1000);
     const key=$('guide-key').value;$('guide-key').value='';
     report('调用中…');display('');
     try{
       const text=await suggest({endpoint:$('guide-url').value,model:$('guide-model').value,key,text:draft.input,signal:ctrl.signal});
       if(current()&&ticket===seq&&pending===ctrl&&!ctrl.signal.aborted){
         display(text?draft.text.split('\n')[0]+'\n'+text:'',!!text);report(text?'请核对建议':'无变化');
       }
     }catch(error){
       if(current()&&ticket===seq&&pending===ctrl){
         display($('guide-only').checked?'':draft.text);
         const reason=['建议重复素材','建议含预写对白','建议过长','建议格式无效','返回格式无效'].includes(error.message)?error.message:'调用失败或超时';
         report(reason+($('guide-only').checked?'，本轮不追加':'，已退回本地资料'));
       }
     }finally{clearTimeout(timer);if(pending===ctrl)pending=null}
   });
   click('guide-stop',()=>{if(pending){seq++;cancel();display($('guide-only').checked?'':draft.text);report('已取消')}});
   click('guide-approve',()=>{
     check(current()&&result&&!pending,'资料过期或没有待确认内容');
     check(!$('guide-only').checked||advised,'仅建议模式需先获得有效建议');
     check(off,'未连接 LC 处理器');
     approved={target:b.target,proof:src.proof,raw,text:result};report('已启用 · 等待下一次正文');
   });
 }};
 function approve(target,proof,raw,text,validate){
   check(off&&openStore().raw===raw&&target===identity(get()),'连接或资料已变化');
   approved={target,proof,raw,text,validate};
 }
 return {plugin,process,attach,disconnect,clear,cancel,approve};
}
