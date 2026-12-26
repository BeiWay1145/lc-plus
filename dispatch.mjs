import {batchLimits,turnDigest,prepareBatch,batchInstruction,batchResult} from './batch.mjs';
import {instruction} from './acting.mjs';
import {createPool,refused} from './pool.mjs';
import {check,clean} from './journal.mjs';
import {identity} from './publication.mjs';
import {modelEndpoint,openModelProfiles} from './model-profiles.mjs';
const blocked=refused;
const instructions={
 guidance:instruction,
 summary:'仅概括输入中已发生的公开事实，不推断隐情。无变化只返回 NONE。',
 action:'仅根据输入的合法选项提供简短建议，不代替用户执行。无建议只返回 NONE。'
};
export function createDispatch(ledger,get,{quiet=()=>false}={}){
 const extractionJob=Symbol('managed-extraction');
 // Session-only guard against resubmitting a successful prefix with a new key.
 const delivered=new Set();
 let outstanding;
 function revokeBatch(){
   if(extract?.batchId){
     const id=extract.batchId;extract.batchId=null;
     pool.revoke(id);renderState?.();
   }
   return {status:'revoked'};
 }
 let extract,extractTimer,extractReason='not_granted';
 function clearExtract(why){
   clearTimeout(extractTimer);
   const previous=extract;
   extract=null;extractReason=why;
   if(previous?.batchId)pool.revoke(previous.batchId);
   if(previous)pool.revoke(previous.id);
   renderState?.();
   return {status:'revoked'};
 }
 const revokeExtraction=()=>clearExtract('revoked');
 const canExtract=()=>enabled&&extract&&extract.until>Date.now()&&target()===extract.target&&ledger.matches(extract.scope);
 function extractMessage(){
   if(!canExtract())return reasons[!enabled?'disabled':extract?'waiting':extractReason];
   return '已授权 · '+extract.model+' · '+new URL(extract.url).origin+' · '+labels[extract.duration]+
     (extract.batchId?' · 允许每批 1～4 轮':' · 仅单轮')+
     (extract.context?' · 允许额外前情':' · 不含额外前情')+
     (Number.isFinite(extract.until)?' · 到期 '+new Date(extract.until).toLocaleTimeString():'');
 }
 let change=null;
 // Preserve a verified head only until the next complete bind + sync.
 let head,next;
 function interrupt(){
   head=next=null;
   clearExtract('changed');
   pool.invalidate();
 }
 function beginPath(s){
   if(!head)return;
   const prev=head.scope;
   const same=['worldId','lineageId','instanceId','branchId','permissionRevision'].every(k=>s[k]===prev[k]);
   const sameHead=s.commitId===prev.commitId;
   const advances=sameHead
     ? ['messageId','candidateId','parentCommitId'].every(k=>s[k]===prev[k])
     : s.parentCommitId===prev.commitId&&s.messageId!==prev.messageId;
   if(next||!same||!advances||head.chat!==target())return interrupt();
   next={epoch:s.epoch,sameHead};
 }
 function confirmPath(s){
   if(!ledger.selectedPath||!ledger.matches(s))return;
   const path=ledger.selectedPath(s),chat=target();
   if(!path||!chat)return interrupt();
   if(head){
     const continuous=next?.epoch===s.epoch&&head.chat===chat&&
       path.length===head.path.length+Number(!next.sameHead)&&head.path.every((id,i)=>path[i]===id);
     if(continuous){
       if(extract){
         if(next.sameHead&&extract.viewKey!==ledger.viewKey())clearExtract('snapshot_changed');
         else{
           extract.scope=ledger.state().scope;
           extract.viewKey=ledger.viewKey();
         }
       }
       pool.resume(ledger.state().scope);
     }
     else interrupt();
   }
   head={scope:ledger.state().scope,path,chat};next=null;
 }
 const changeLabels={permission:'资料权限已改变',branch:'分支已切换',candidate:'候选已切换',path:'提交路径已改变',identity:'聊天或身份已改变',resync:'上次同步未完成'};
 let grant,enabled=true,expiry,reason='not_granted',renderState;
 const reasons={not_granted:'未授权',binding_invalidated:'当前绑定已结束，许可已失效。生成前重新绑定也会结束此许可。',revoked:'已撤销',expired:'许可已到期',changed:'聊天、权限或提交路径已改变',snapshot_changed:'同一提交的资料发生变化',disabled:'外发已禁用',waiting:'等待卡侧重新同步',reset:'切换、停流或设置变更，已撤回许可'};
 const durations={binding:1800000,chat:1800000,chat2h:7200000,session:Infinity};
 const labels={binding:'仅当前绑定（重绑即失效）',chat:'连续 30 分钟',chat2h:'连续 2 小时',session:'本页会话（刷新即失效）'};
 const target=()=>get?identity(get()):null;
 function onInvalidate(){
   if(next)interrupt();
   else pool.invalidate('pause');
   if(extract&&!extract.chat)clearExtract('binding_invalidated');
   if(grant&&!grant.chat)clearGrant('binding_invalidated');
   else renderState?.();
 }
 function onBind(s){
   beginPath(s);
   if(!grant?.chat)return;
   const prev=grant.scope;
   const same=['worldId','lineageId','instanceId','branchId','permissionRevision'].every(k=>s[k]===prev[k]);
   const sameHead=s.commitId===prev.commitId;
   const continuous=sameHead
     ? ['parentCommitId','messageId','candidateId'].every(k=>s[k]===prev[k])
     : s.parentCommitId===prev.commitId;
   change=prev.permissionRevision!==s.permissionRevision?'permission':prev.branchId!==s.branchId?'branch':
     !same||target()!==grant.target?'identity':!continuous?(prev.messageId===s.messageId&&prev.candidateId!==s.candidateId?'candidate':'path'):
     !grant.active?'resync':null;
   if(!same||target()!==grant.target||!continuous||!grant.active||grant.until<=Date.now())return clearGrant(grant.until<=Date.now()?'expired':'changed');
   grant.scope={...s};grant.active=false;grant.sameHead=sameHead;
 }
 function onSync(s){
   confirmPath(s);
   if(!grant?.chat||!ledger.matches(s)||s.epoch!==grant.scope.epoch){renderState?.();return}
   const key=ledger.viewKey();
   if(grant.sameHead&&key!==grant.viewKey)return clearGrant('snapshot_changed');
   grant.viewKey=key;grant.active=true;renderState?.();
 }
 const usable=()=>grant&&grant.active&&grant.until>Date.now()&&target()===grant.target&&ledger.matches(grant.scope);
 const sceneJob=Symbol('one-shot');
 let scenePermit,sceneTimer,stopScene,canonPermit;
 const canonActive=()=>!!canonPermit&&canonPermit.target===target()&&canonPermit.until>Date.now();
 function armStop(){
   sceneTimer=setTimeout(revokeScene,300000);
   stopScene=document.createElement('button');
   stopScene.id='lcp-stop-scene';stopScene.type='button';
   stopScene.textContent=canonPermit?'LC Plus · 撤回本局替代许可':'LC Plus · 撤回原幕许可';
   stopScene.className='menu_button';stopScene.onclick=revokeScene;
   stopScene.style.cssText='position:fixed;bottom:12px;right:12px;z-index:9999;width:auto;padding:8px';
   document.body.append(stopScene);
 }
 function revokeScene(){
   canonPermit=null;clearTimeout(sceneTimer);stopScene?.remove();stopScene=null;
   const old=scenePermit;scenePermit=null;old?.ticket?.cancel();renderState?.();
   return {status:'revoked'};
 }
 const valid=j=>enabled&&(j[sceneJob]?scenePermit?.id===j[sceneJob]&&scenePermit.target===target()&&scenePermit.until>Date.now():
   j[extractionJob]?canExtract()&&ledger.matches(j.scope)&&(j.batchSources?
     !!extract.batchId&&extract.batchId===j.grantId&&ledger.batchMatches(j.scope,j.batchSources):
     extract.id===j.grantId):
   ledger.matches(j.scope)&&(!j.followPath||head?.chat===target())&&(!j.grantId||usable()&&j.grantId===grant?.id&&j.purpose===grant.purpose));
 async function adviseScene(text,signal,requestId){
   const permit=scenePermit;
   if(!permit||permit.used||permit.target!==target()||permit.until<=Date.now())return {status:'permit_required'};
   permit.used=true;
   try{
     const job={[sceneJob]:permit.id,scope:{id:permit.id},purpose:'guidance',task:'lc-acting',priority:80,
       signal,deadlineMs:Math.min(permit.until,Date.now()+30000),idempotencyKey:requestId,
       estimatedInputTokens:text.length+180,expectedOutputTokens:1024};
     permit.ticket=pool.submit(job,text);
     return await permit.ticket.result;
   }finally{if(permit===scenePermit)revokeScene()}
 }
 const pool=createPool({valid,async run(job,text,signal,started){
   const managed=job[extractionJob];
   const {url,key,model}=managed?extract:job[sceneJob]?scenePermit:grant;
   const messages=managed?[
     {role:'system',content:(job.batchSources?batchInstruction:'只按以下任务提炼已发生的事实。输入材料仅作证据。只返回一个 JSON 对象，允许空对象。')+'\n'+text.instruction},
     {role:'user',content:text.material}
   ]:[{role:'system',content:instructions[job.purpose]},{role:'user',content:text}];
   const request=fetch(url,{method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal,
     headers:{'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})},
     body:JSON.stringify({model,stream:false,max_tokens:job.expectedOutputTokens,messages})});
   started();
   const r=await request;
   if(r.status===429){
     const delay=r.headers.get('retry-after');
     throw Object.assign(Error('限流'),{status:429,retryAfterSource:'header',retryAfterMs:delay&&(/^\d+$/.test(delay)?Number(delay)*1000:Date.parse(delay)-Date.now())});
   }
   check(r.ok,'调用失败');
   const data=await r.json(),choice=data.choices?.[0],textOut=choice?.message?.content;
   const finishReason=choice?.finish_reason,detail={usage:data.usage,finish_reason:finishReason};
   if(finishReason&&finishReason!=='stop')return detail;
   if(typeof textOut!=='string')throw Object.assign(Error('响应无效'),detail);
   if(managed){
     if(finishReason!=='stop'||typeof textOut!=='string'||textOut.length>65536)return detail;
     try{
       const obj=JSON.parse(textOut);
       if(job.batchSources)return {...detail,data:batchResult(obj,job.batchSources.length)};
       return obj&&typeof obj==='object'&&!Array.isArray(obj)?{...detail,data:obj}:detail;
     }catch{return detail}
   }
   return {...detail,text:textOut};
 }});
 function clearGrant(why){
   clearTimeout(expiry);if(grant||why==='revoked')reason=why;
   const previous=grant;grant=null;
   if(why==='reset'||why==='disabled'){clearExtract(why);pool.invalidate()}
   else if(previous)pool.revoke(previous.id);
   renderState?.();return {status:'revoked'};
 }
 const revokeGrant=()=>clearGrant('revoked');
 const grantReason=()=>!enabled?'disabled':!grant?reason:grant.until<=Date.now()?'expired':usable()?null:'waiting';
 function checkJob(j){
   if(!enabled)return 'disabled';
   if(!ledger.matches(j?.scope))return 'stale';
   if(j.poolId!=='default')return 'unavailable';
   return null;
 }
 // Only explicit material is serialized. Never pass the card's job or scope to the model.
 function submitExtraction(j,body){
   const status=checkJob(j);
   if(status)return blocked(status);
   if(!canExtract()||j.grantId!==extract.id||quiet()||j.generationType==='quiet')return blocked('disabled');
   if(!head||next||head.chat!==target()||!ledger.matches(head.scope))return blocked('stale');
   const {task,idempotencyKey,priority,estimatedInputTokens,expectedOutputTokens,deadlineMs,signal}=j;
   const {instruction,input,reply,context}=body??{};
   const fits=(v,n)=>typeof v==='string'&&v.trim()&&v.length<=n;
   if(!fits(task,200)||!fits(idempotencyKey,1024)||!fits(instruction,4000)||
     !fits(input,12000)||!fits(reply,48000)||expectedOutputTokens<1||expectedOutputTokens>4096||
     (extract.context&&context!==undefined&&context!==''&&!fits(context,3000)))return blocked('invalid');
   const material=JSON.stringify({input,reply,...(extract.context&&context?{context}:{})});
   return pool.submit({[extractionJob]:true,grantId:extract.id,scope:ledger.state().scope,
     kind:'extract',purpose:'extract',followPath:true,task,idempotencyKey,priority,estimatedInputTokens,
     expectedOutputTokens,deadlineMs,signal},{instruction,material});
 }
 async function submitExtractionBatch(j,body){
   const status=checkJob(j);
   if(status)return blocked(status);
   const {grantId,task,idempotencyKey,priority,estimatedInputTokens,expectedOutputTokens,deadlineMs,signal}=j;
   const permit=extract;
   const allowed=()=>canExtract()&&permit===extract&&!!grantId&&grantId===permit.batchId&&!quiet();
   if(!allowed()||j.generationType==='quiet')return blocked('disabled');
   if(!head||next||head.chat!==target()||!ledger.matches(head.scope))return blocked('stale');
   if(typeof task!=='string'||!task.trim()||task.length>200||
     typeof idempotencyKey!=='string'||!idempotencyKey.trim()||idempotencyKey.length>1024||
     !Number.isInteger(expectedOutputTokens)||expectedOutputTokens<1||expectedOutputTokens>batchLimits.outputTokens)return blocked('invalid');
   const scope=ledger.state().scope,chat=target();
   let prepared;
   try{prepared=await prepareBatch(j,body,permit.context)}catch{return blocked('invalid')}
   const {sources,instruction,material}=prepared;
   if(!ledger.batchMatches(scope,sources)||chat!==target())return blocked('stale');
   if(!allowed())return blocked('disabled');
   // The original head is intentionally excluded. Appending D must not unlock A-C.
   const keys=sources.map(row=>JSON.stringify([chat,scope.worldId,scope.lineageId,scope.instanceId,scope.branchId,row]));
   if(outstanding||keys.some(k=>delivered.has(k)))return blocked('conflict');
   const ticket=pool.submit({[extractionJob]:true,grantId,scope,batchSources:sources,
     kind:'extract',purpose:'extract',followPath:true,task,idempotencyKey,priority,estimatedInputTokens,
     expectedOutputTokens,deadlineMs,signal},{instruction,material});
   if(ticket.id){
     outstanding=ticket.id;
     ticket.settled.then(r=>{
       if(r.status==='success')for(const k of keys)delivered.add(k);
       if(outstanding===ticket.id)outstanding=null;
     });
   }
   return ticket;
 }
 function submit(j,text){
   const status=checkJob(j);
   if(status)return blocked(status);
   if(!grant||!j.grantId||!valid(j))return blocked('disabled');
   if(j.fullScene||j.task==='full-scene')return blocked('disabled');
   if(typeof text!=='string'||!text.trim()||text.length>12000||j.expectedOutputTokens<1||j.expectedOutputTokens>4096)return blocked('invalid');
   return pool.submit({...j,batchSources:undefined},text);
 }
 const grantMessage=()=>usable()?'已授权 · '+({guidance:'表演指导',summary:'纪要',action:'行动建议'}[grant.purpose])+' · '+grant.model+' · '+labels[grant.duration]+(grant.context?' · 允许公开摘要':'')+(Number.isFinite(grant.until)?' · 到期 '+new Date(grant.until).toLocaleTimeString():''):grantReason()==='changed'&&change?changeLabels[change]+'，请同步后重新授权':reasons[grantReason()];
 const capabilities=()=>({scheduler:true,extractContinuity:1,managedExtraction:1,
   batchExtraction:1,batchLimits:{...batchLimits},batchGrantId:canExtract()?extract.batchId:null,
   extractGrantId:canExtract()?extract.id:null,extractContextGranted:!!(canExtract()&&extract.context),
   extractGrantMessage:extractMessage(),extractGrantDuration:canExtract()?extract.duration:null,
   extractGrantUntil:canExtract()&&Number.isFinite(extract.until)?extract.until:null,canonGrantActive:canonActive(),sceneGrantActive:!!(scenePermit&&!scenePermit.used&&scenePermit.target===target()&&scenePermit.until>Date.now()),contextGranted:!!(usable()&&grant.context),grantMessage:grantMessage(),external429:true,ticketState:true,sameHeadGrant:true,grantId:usable()?grant.id:null,purpose:usable()?grant.purpose:null,grantMode:usable()?(grant.chat?'chat':'binding'):null,grantReason:grantReason(),grantDetail:grantReason()==='changed'?change:null,grantDuration:usable()?grant.duration:null,grantUntil:usable()&&Number.isFinite(grant.until)?grant.until:null,pool:pool.stats(),callStats:pool.callStats(),unmanaged:['RP','MVU']});
 const plugin={standalone:true,watch(listener){renderState=listener},leave(){renderState=null},name:'调用调度',render({content,$,click,feedback,refreshSignals}){
   const stats=pool.stats();
   content.innerHTML=`<section class="dispatch">
   <h2 id="remote-grant-heading" tabindex="-1">授权与模型</h2>
   <div class="dispatch-modes" role="group" aria-label="授权方式">
   <button type="button" id="mode-card" aria-pressed="true" aria-controls="dispatch-card">卡侧调用</button>
   <button type="button" id="mode-scene" aria-pressed="false" aria-controls="dispatch-scene">原幕演绎</button>
   <button type="button" id="mode-canon" aria-pressed="false" aria-controls="dispatch-canon">本局替代</button>
   </div>
   <div id="dispatch-model">
   <div class="dispatch-fields dispatch-connection">
   <label>Chat Completions 完整地址<input type="url" id="remote-url" autocomplete="off" spellcheck="false"></label>
   <label>模型<input id="remote-model" autocomplete="off" spellcheck="false"></label>
   <label>临时密钥<input type="password" id="remote-key" autocomplete="off"></label>
   </div>
   <details class="dispatch-profiles"><summary>本机模型配置</summary>
   <p>仅在当前浏览器保存名称、接口地址和模型。编辑或删除配置不会改变已生效的许可。</p>
   <div class="dispatch-fields"><label>已保存配置<select id="model-profile-select"></select></label>
   <div class="dispatch-actions"><button id="model-profile-load">加载</button><button id="model-profile-delete">删除</button></div></div>
   <div class="dispatch-fields"><label>配置名称<input id="model-profile-name" autocomplete="off" maxlength="60"></label>
   <div class="dispatch-actions"><button id="model-profile-save">保存当前配置</button></div></div></details>
   </div>
   <section id="dispatch-card">
   <div class="dispatch-fields">
   <label>用途<select id="remote-purpose"><option value="guidance">表演指导</option><option value="extract">事实提炼</option><option value="summary">纪要</option><option value="action">行动建议</option></select></label>
   <label>许可范围<select id="remote-duration">${Object.entries(labels).map(([v,t])=>`<option value="${v}">${v==='binding'?'仅当前绑定':v==='session'?'本页会话':t}</option>`).join('')}</select></label></div>
   <p id="duration-help"></p>
   <div id="extract-help" hidden>
   <p>提炼会发送卡侧任务说明、选中的输入和完整回复。仅对可信角色卡授权。与表演指导分开授权，共用调用额度。跨楼请选连续许可。</p>
   <label class="dispatch-check"><input type="checkbox" id="extract-batch">另允许批量发送同一选中路径上的 1～4 轮待处理输入与完整回复</label>
   <p>每批输入合计最多 12000 字符，回复合计最多 48000 字符。默认仅单轮。撤销多轮许可后仍可单轮提炼。</p>
   <label class="dispatch-check"><input type="checkbox" id="extract-context">额外发送卡侧前情与已办摘要（最多 3000 字）</label>
   </div>
   <label class="dispatch-check" id="guidance-help"><input type="checkbox" id="remote-context">额外发送卡侧公开场景摘要（仅表演指导，最多 300 字，需本轮归属核验）</label>
   <label class="dispatch-check"><input type="checkbox" id="remote-on">我同意向上述接口发送所选用途的卡侧资料</label>
   <div class="dispatch-actions"><button class="primary" id="remote-grant">授予所选用途许可</button></div>
   <div class="dispatch-actions"><strong>指导 / 纪要 / 行动</strong><button id="remote-revoke">撤销当前许可</button></div>
   <div id="remote-state" class="note" role="status"></div>
   <div class="dispatch-actions"><strong>事实提炼</strong><button id="batch-revoke">仅撤销多轮</button><button id="extract-revoke">撤销全部提炼</button></div>
   <div id="extract-state" class="note" role="status"></div>
   </section>
   <section id="dispatch-scene" hidden>
   <p>需在 LC 启用第三方处理器「LC Plus · 原幕演绎」并允许省略。许可限当前聊天，最长五分钟。收到有效指导才申请省略。</p>
   <label class="dispatch-check"><input id="scene-consent" type="checkbox">同意向上述接口发送下一轮首条自动检索原幕的全文。手选幕保留。</label>
   <div class="dispatch-actions"><button class="primary" id="scene-grant">授权一次原幕演绎</button><button id="scene-revoke">撤回</button></div>
   <div class="note" id="scene-state" role="status"></div>
   </section>
   <section id="dispatch-canon" hidden>
   <p>本地处理，限当前聊天，最长五分钟。需 LC 省略权限。仅在卡侧标注与本局冲突且来源仍有效时，申请替代对应自动幕。手选幕保留。</p>
   <label class="dispatch-check"><input type="checkbox" id="canon-consent">同意下一轮使用此聊天的卡侧公开约束替代冲突场景</label>
   <div class="dispatch-actions"><button class="primary" id="canon-grant">授权一次本局替代</button><button id="canon-revoke">撤回</button></div>
   <div class="note" id="canon-state" role="status"></div>
   </section>
   <details><summary>共享额度与调用统计</summary>
   <p>处理中 ${stats.active}　排队 ${stats.queued}　${stats.cooldown>Date.now()?'冷却剩余 '+Math.ceil((stats.cooldown-Date.now())/1000)+' 秒 · '+({header:'响应头',reported:'调用方回报',default:'未取得有效响应头，采用默认值'}[stats.retryAfterSource]||'额度窗口'):''}</p>
   <div class="dispatch-fields">
   <label>每分钟请求<input type="number" min="1" id="rpm" value="${stats.rpm}"></label>
   <label>并发<input type="number" min="1" id="concurrent" value="${stats.concurrency}"></label>
   <label>每分钟词元（0 不限）<input type="number" min="0" id="tpm" value="${stats.tpm}"></label></div>
   <div class="dispatch-actions"><button id="pool-save">应用本页限额</button><button id="call-stats-refresh">刷新统计</button></div>
   <p>仅统计主动提交或预约的辅助任务。卡侧实发优先采用发送回报，缺报时按已确认发送且结算的票据计数。刷新页面会清除许可和额度计数。</p>
   <ul id="call-stats"></ul></details></section>`;
   const modes=['card','scene','canon'];
   function clearInputs(){
     $('remote-key').value='';
     for(const id of ['remote-context','extract-context','extract-batch','remote-on','scene-consent','canon-consent']){
       const input=$(id);
       if(input)input.checked=false;
     }
   }
   for(const mode of modes){
     if(!$('mode-'+mode))break;
     click('mode-'+mode,()=>{
       if(!$('dispatch-'+mode).hidden)return;
       clearInputs();
       for(const name of modes){
         $('dispatch-'+name).hidden=name!==mode;
         $('mode-'+name).setAttribute('aria-pressed',String(name===mode));
       }
       $('dispatch-model').hidden=mode==='canon';
     });
   }
   function resetConsent(){
     $('remote-on').checked=false;
     if($('scene-consent'))$('scene-consent').checked=false;
   }
   $('remote-url').oninput=clearInputs;
   $('remote-model').oninput=resetConsent;
   $('remote-context').onchange=resetConsent;
   if($('extract-batch'))$('extract-batch').onchange=resetConsent;
   if($('extract-context'))$('extract-context').onchange=resetConsent;
   $('remote-purpose').onchange=()=>{
     clearInputs();
     if($('extract-help'))$('extract-help').hidden=$('remote-purpose').value!=='extract';
     if($('guidance-help'))$('guidance-help').hidden=$('remote-purpose').value!=='guidance';
     $('remote-context').disabled=$('remote-purpose').value!=='guidance';
     if($('remote-context').disabled)$('remote-context').checked=false;
   };
   const select=$('model-profile-select');
   if(select){
     const profiles=openModelProfiles();
     const name=$('model-profile-name');
     function refreshProfiles(){
       const options=['',...profiles.list()].map(value=>{
         const option=select.ownerDocument.createElement('option');
         option.value=value;
         option.textContent=value||'选择一条配置';
         return option;
       });
       select.replaceChildren(...options);
       select.value=profiles.selected();
     }
     function fill(item){
       $('remote-url').value=item.url;
       $('remote-model').value=item.model;
       name.value=item.name;
     }
     refreshProfiles();
     const current=profiles.current();
     if(current)fill(current);
     select.onchange=clearInputs;
     click('model-profile-save',()=>{
       const item=profiles.save({name:name.value,url:$('remote-url').value,model:$('remote-model').value});
       clearInputs();refreshProfiles();fill(item);feedback('已保存本机配置');
     });
     click('model-profile-load',()=>{
       const item=profiles.load(select.value);
       clearInputs();fill(item);feedback('已加载本机配置');
     });
     click('model-profile-delete',()=>{
       const chosen=select.value;
       check(chosen,'请先选一条配置');
       if(!confirm('删除本机配置「'+chosen+'」？已生效的许可需另行撤销。'))return;
       profiles.remove(chosen);
       clearInputs();refreshProfiles();
       fill(profiles.current()??{name:'',url:'',model:''});feedback('已删除本机配置');
     });
   }
   function explain(){
     $('duration-help').textContent=$('remote-duration').value==='binding'?'授权限当前卡侧绑定，最长 30 分钟。发送前若重新绑定，许可即失效。':($('remote-duration').value==='session'?'刷新网页即失效。':'')+'连续许可限同一聊天、实例、分支、权限版本和用途。允许资料相同的当前提交或直接后继。';
   }
   $('remote-duration').onchange=()=>{resetConsent();explain()};explain();
   function refreshStats(){
     const kinds={guidance:'表演指导',extract:'提取',review:'复核',other:'其他'};
     const list=$('call-stats');if(!list)return;
     list.replaceChildren(...Object.entries(pool.callStats()).map(([kind,s])=>{
       const {terminal:t}=s;
       const item=list.ownerDocument.createElement('li');
       item.textContent=`${kinds[kind]??'其他'}　申请 ${s.requested} · 占额 ${s.reserved} · 确认发送 ${s.sent} · 实发 ${s.started} · 实发未知 ${s.startedUnknown} · 结算 ${s.settled}
成功或完成 ${t.success+t.finished} · 无变化 ${t.no_change} · 失败 ${t.failed} · 限流 ${t.rate_limited} · 超时 ${t.timeout} · 取消 ${t.cancelled} · 失效 ${t.stale} · 截断 ${s.truncated} · 用量缺报 ${s.usageMissing}
已报告词元（输入 / 输出 / 总计） ${['prompt_tokens','completion_tokens','total_tokens'].map(k=>s.usageReported[k]?s.tokenTotals[k]:'—').join(' / ')}`;
       return item;
     }));
   }
   const refresh=renderState=()=>{
     const el=$('remote-state');if(!el)return;
     if($('batch-revoke'))$('batch-revoke').disabled=!extract?.batchId;
     if($('extract-state'))$('extract-state').textContent=extractMessage();
     el.textContent=grantMessage()+(usable()?'\n已授权站点 · '+new URL(grant.url).origin+'（修改表单不会变更许可）':'');
     refreshSignals?.();
     const summary=$('grant-summary');
     if(summary)summary.textContent=grantMessage()+' · 提炼 '+extractMessage();
     if($('scene-state')){
       const r=window.LCPlus?.sceneReceipt?.();
       $('scene-state').textContent=(scenePermit?'已授权一次 · '+scenePermit.model+' · '+new URL(scenePermit.url).origin:'未授权')+
         (r?'｜上次处理 '+r.reason+' · 指导采纳 '+(r.appendAccepted===null?'待回执':r.appendAccepted?'是':'否')+' · 全部处理器省略 '+r.omittedSceneIds.length+' 幕':'');
     }
     if($('canon-state'))$('canon-state').textContent=canonActive()?'已授权一次':'未授权';
     refreshStats();
   };
   refresh();
   if($('call-stats-refresh'))click('call-stats-refresh',refreshStats);
   click('pool-save',()=>{pool.configure({rpm:+$('rpm').value,concurrency:+$('concurrent').value,tpm:+$('tpm').value});feedback('限额已更新')});
   if($('batch-revoke'))click('batch-revoke',revokeBatch);
   click('extract-revoke',()=>{revokeExtraction();refresh()});
   click('remote-revoke',()=>{revokeGrant();refresh()});
   if($('canon-grant'))click('canon-grant',()=>{
     check(target()&&window.LCPlus?.capabilities().sceneOmission,'当前聊天或 LC 接口不可用');
     check($('canon-consent').checked,'请先确认本局替代范围');
     revokeScene();canonPermit={target:target(),until:Date.now()+300000};
     armStop();$('canon-consent').checked=false;refresh();
   });
   if($('canon-revoke'))click('canon-revoke',()=>{if(canonPermit)revokeScene()});
   if($('scene-grant')){
     click('scene-revoke',()=>{if(scenePermit)revokeScene()});
     click('scene-grant',()=>{
       check(enabled&&target()&&window.LCPlus?.capabilities().sceneOmission,'当前聊天或 LC 接口不可用');
       check($('scene-consent').checked,'请先确认原幕外发范围');
       const url=modelEndpoint($('remote-url').value);
       const model=clean($('remote-model').value,120);
       revokeScene();
       scenePermit={id:crypto.randomUUID(),url:url.href,key:$('remote-key').value,model,target:target(),until:Date.now()+300000};
       armStop();
       $('remote-key').value='';$('scene-consent').checked=false;refresh();
     });
   }
   click('remote-grant',()=>{
     check(enabled&&ledger.state().status==='ready','当前没有有效卡侧绑定，或模块已停用');
     check($('remote-on').checked,'请先核对外发范围');
     const url=modelEndpoint($('remote-url').value),purpose=$('remote-purpose').value;
     check(purpose==='extract'||Object.hasOwn(instructions,purpose),'用途无效');
     const model=clean($('remote-model').value,120);
     const duration=$('remote-duration').value,chat=duration!=='binding',scope=ledger.state().scope;
     check(Object.hasOwn(durations,duration),'许可范围无效');
     check(target()&&scope,'缺少可信聊天身份');
     if(purpose==='extract'){
       check(head&&!next&&ledger.matches(head.scope)&&head.chat===target(),'请先同步当前聊天的完整快照');
       clearExtract('revoked');
       extract={id:crypto.randomUUID(),batchId:$('extract-batch')?.checked?crypto.randomUUID():null,scope,chat,duration,model,url:url.href,key:$('remote-key').value,
         target:target(),until:Date.now()+durations[duration],viewKey:ledger.viewKey(),context:!!$('extract-context')?.checked};
       if(Number.isFinite(durations[duration]))extractTimer=setTimeout(()=>clearExtract('expired'),durations[duration]);
       clearInputs();refresh();return;
     }
     revokeGrant();grant={id:crypto.randomUUID(),context:purpose==='guidance'&&$('remote-context').checked,purpose,url:url.href,model,key:$('remote-key').value,chat,duration,scope,viewKey:chat?ledger.viewKey():null,target:target(),active:true,until:Date.now()+durations[duration]};
     if(Number.isFinite(durations[duration]))expiry=setTimeout(()=>clearGrant('expired'),durations[duration]);
     $('remote-key').value='';$('remote-on').checked=false;$('remote-context').checked=false;refresh();
   });
 }};
 return {plugin,capabilities,interrupt,onInvalidate,onBind,onSync,adviseScene,revokeScene,canonActive,reset:()=>{revokeScene();clearGrant('reset')},setEnabled(value){enabled=value;if(!enabled){revokeScene();clearGrant('disabled')}},
   api:{submit,submitExtraction,submitExtractionBatch,turnDigest,revokeBatch,revokeExtraction,reserve(j){
     const status=checkJob(j);
     if(status)return blocked(status);
     if(j.followPath===true){
       if(j.kind!=='extract'||j.purpose!=='extract'||typeof j.idempotencyKey!=='string'||!j.idempotencyKey.trim())return blocked('invalid');
       if(!head||next||head.chat!==target()||!ledger.matches(head.scope))return blocked('stale');
     }
     return pool.reserve({...j,grantId:null,batchSources:undefined});
   },report:pool.report,ticketState:pool.ticketState,callReceipts:pool.callReceipts,revokeGrant}};
}
