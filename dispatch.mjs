import {selectionInput,selectionOutput,selectionInstruction,selectionLimits} from './selection.mjs';
import {chainEditor,chainMarkup} from './chain-editor.mjs';
import {callNotices} from './call-notice.mjs';
import {serviceError} from './call-diagnostics.mjs';
import {modelSettings,probe,endpoint} from './model-settings.mjs';
import {batchLimits,turnDigest,prepareBatch,batchInstruction,batchResult} from './batch.mjs';
import {instruction} from './acting.mjs';
import {createPool,refused} from './pool.mjs';
import {check} from './journal.mjs';
import {identity} from './publication.mjs';
import {openModelProfiles} from './model-profiles.mjs';
const blocked=refused;
const instructions={
 guidance:instruction,
 summary:'仅概括输入中已发生的公开事实，不推断隐情。无变化只返回 NONE。',
 action:'仅根据输入的合法选项提供简短建议，不代替用户执行。无建议只返回 NONE。'
};
export function createDispatch(ledger,get,{quiet=()=>false,storage,checkPrompt}={}){
 const settings=modelSettings(storage);
 // Preferences are branch-scoped. A remembered key is display-only until
 // the current chat and the newly synced head have both been verified.
 let lastBinding;
 function binding(s){
   const chat=target();
   if(!chat||!s)return null;
   const parts=[chat,s.worldId,s.lineageId,s.instanceId,s.permissionRevision];
   return {chat,legacy:JSON.stringify(parts),id:JSON.stringify([...parts,s.branchId])};
 }
 function visibleBinding(){
   return lastBinding?.chat===target()?lastBinding:null;
 }
 function room(){
   if(!head||next||head.chat!==target()||!ledger.matches(head.scope))return null;
   const id=binding(head.scope)?.id;
   return id&&id===visibleBinding()?.id?id:null;
 }
 const scopeKey=()=>room()??visibleBinding()?.id??(target()?JSON.stringify(['manual',target()]):null);
 function missingKey(room,purpose){
   const c=settings.selected(room,purpose);
   return !!c?.needsKey&&!c.key;
 }
 function modelStatus(){
   const id=room(),seen=visibleBinding(),saved=settings.read();
   const flags=seen&&settings.options(seen.id);
   const preferences={};
   for(const k of ['guidance','context','extract','batch','extractContext'])preferences[k]=!!flags?.[k];
   const state=!id?(seen?'waiting':'unbound'):!enabled?'disabled':
     !flags&&settings.options(seen.legacy)?'legacy':
     (flags?.guidance&&missingKey(id,flags.purpose)||flags?.extract&&missingKey(id,'extract')||flags?.selection&&missingKey(id,'selection')||!flags?.selection&&!flags?.guidance&&!flags?.extract&&saved?.needsKey&&!saved.key)?'missing_key':
     !flags?.selection&&!flags?.guidance&&!flags?.extract?'off':
     (flags.selection&&!canSelect()||flags.guidance&&!usable()||flags.extract&&!canExtract()||flags.batch&&!extract?.batchId)?'waiting':'ready';
   const labels={waiting:'等待同步',unbound:'未绑定',disabled:'已禁止',legacy:'需确认分支',missing_key:'待补密钥',off:'未启用',ready:'已启用'};
   return {state,preferences,editable:!!id&&state!=='waiting',label:labels[state]};
 }
 function configure(input){
   check(!get?.()?.isGenerating?.(),'请等待生成结束');
   const id=room();
   check(id||(!visibleBinding()&&!input.guidance&&!input.extract&&!input.selection),'请先同步当前角色卡');
   settings.save(input,id??scopeKey());
   revokeScene();
   activate();
 }
 function activate(){
   const s=ledger.state().scope,id=room(),v=settings.options(id);
   if(!enabled||!v||!head||next||head.chat!==target()||!ledger.matches(head.scope))return;
   const base={scope:s,target:target(),room:id,chat:true,duration:'saved',viewKey:ledger.viewKey()};
   function route(purpose){
     if(missingKey(id,purpose))return null;
     return {...base,routes:settings.routes(id,purpose),...settings.connection(id,purpose),connectionId:settings.selected(id,purpose).id??'quick'};
   }
   const same=(g,c)=>g&&c&&g.room===id&&g.url===c.url&&g.model===c.model&&g.key===c.key&&g.connectionId===c.connectionId&&JSON.stringify(g.routes)===JSON.stringify(c.routes);
   const guide=v.guidance&&route(v.purpose),extraction=v.extract&&route('extract');
   const pick=v.selection&&route('selection'),retries=v.selectionRetries??0;
   if(pick&&(!Number.isInteger(retries)||retries<0||retries>selectionLimits.retries))clearSelection();
   else{
     if(pick&&!v.plan.enabled)pick.routes[0].retries=retries;
     if(!same(selection,pick)||selection.retries!==retries||!ledger.matches(selection.scope)){
       clearSelection();
       if(pick)selection={...pick,retries,id:crypto.randomUUID()};
     }
   }
   if(!same(grant,guide)||grant.context!==v.context||grant.purpose!==v.purpose){
     if(grant)clearGrant('changed');
     if(guide)grant={...guide,id:crypto.randomUUID(),active:true,purpose:v.purpose,context:v.context};
   }
   if(!same(extract,extraction)||extract.context!==v.extractContext){
     if(extract)clearExtract('changed');
     if(extraction)extract={...extraction,id:crypto.randomUUID(),batchId:null,context:v.extractContext};
   }
   if(extract&&v.batch&&!extract.batchId)extract.batchId=crypto.randomUUID();
   if(extract&&!v.batch&&extract.batchId)dropBatch();
   renderState?.();
 }
 function manualModel(purpose='default'){
   check(enabled,'已禁止外发');
   check(!visibleBinding()||room(),'请等待角色卡同步');
   const {url,model,key}=settings.connection(scopeKey(),purpose);
   return {endpoint:url,model,key};
 }
 const selectionJob=Symbol('managed-selection');
 let selection,turnSelection;
 const canSelect=()=>enabled&&selection&&selection.room===room()&&ledger.matches(selection.scope);
 function clearSelection(){
   const id=selection?.id;
   selection=null;
   if(turnSelection){turnSelection.invalid=true;turnSelection.input=null}
   if(id)pool.revoke(id);
 }
 function revokeSelection(){
   settings.disable(selection?.room??visibleBinding()?.id,{selection:false});
   clearSelection();renderState?.();
   return {status:'revoked'};
 }
 function submitSelection(scope,q){
   if(!q||!canSelect()||selection.id!==q.grantId)return blocked('disabled');
   if(!ledger.matches(scope))return blocked('stale');
   if(quiet()||q.preview||q.dryRun||!['normal','regenerate','swipe'].includes(q.generationType))return blocked('skipped');
   const {guardId,generationId,idempotencyKey,catalogRevision,deadlineMs,signal}=q;
   const identifier=v=>typeof v==='string'&&v.trim()&&v.length<=256;
   if(![guardId,generationId,idempotencyKey,catalogRevision].every(identifier)||
     !Number.isSafeInteger(deadlineMs)||deadlineMs>Date.now()+selectionLimits.deadlineMs||
     signal!=null&&!(signal instanceof AbortSignal))return blocked('invalid');
   const claimed=()=>{
     const guard=checkPrompt?.(guardId);
     return guard?.status==='claimed'&&guard.generationId===generationId;
   };
   if(!claimed())return blocked('stale');
   if(signal?.aborted)return blocked('cancelled');
   const prev=turnSelection;
   if(prev?.guardId===guardId&&prev.catalogRevision!==catalogRevision){
     prev.invalid=true;prev.ticket.cancel();return blocked('stale');
   }
   const data=selectionInput(q);
   if(!data)return blocked('invalid');
   if(!data.keys.size)return blocked('skipped');
   if(prev?.guardId===guardId){
     if(prev.invalid||prev.grantId!==selection.id)return blocked('stale');
     return prev.input===data.input&&prev.key===idempotencyKey?prev.ticket:blocked('conflict');
   }
   if(deadlineMs<=Date.now())return blocked('timeout');
   const permit=selection;
   const current=()=>canSelect()&&selection===permit&&claimed()&&!quiet()&&
     q.guardId===guardId&&q.generationId===generationId&&q.catalogRevision===catalogRevision;
   const ticket=pool.submit({[selectionJob]:data.keys,[guardJob]:current,scope:ledger.state().scope,
     task:'catalog',purpose:'selection',grantId:permit.id,priority:85,idempotencyKey,deadlineMs,signal,
     estimatedInputTokens:data.input.length+200,expectedOutputTokens:1024,attemptLimit:1+permit.retries},data.input);
   turnSelection={guardId,catalogRevision,grantId:permit.id,key:idempotencyKey,input:data.input,ticket};
   return ticket;
 }
 const extractionJob=Symbol('managed-extraction');
 // Session-only guard against resubmitting a successful prefix with a new key.
 const delivered=new Set();
 let outstanding;
 function revokeBatch(){
   settings.disable(extract?.room??visibleBinding()?.id,{batch:false});
   return dropBatch();
 }
 function dropBatch(){
   if(extract?.batchId){
     const id=extract.batchId;extract.batchId=null;
     pool.revoke(id);renderState?.();
   }
   return {status:'revoked'};
 }
 let extract,extractReason='not_granted';
 function clearExtract(why){
   const previous=extract;
   extract=null;extractReason=why;
   if(previous?.batchId)pool.revoke(previous.batchId);
   if(previous)pool.revoke(previous.id);
   renderState?.();
   return {status:'revoked'};
 }
 const revokeExtraction=()=>{settings.disable(extract?.room??visibleBinding()?.id,{extract:false,batch:false,extractContext:false});return clearExtract('revoked')};
 const canExtract=()=>enabled&&extract&&target()===extract.target&&ledger.matches(extract.scope);
 function extractMessage(){
   if(!canExtract())return reasons[!enabled?'disabled':extract?'waiting':extractReason];
   return '提炼已启用 · '+extract.model+(extract.batchId?' · 每批 1～4 轮':' · 单轮')+(extract.context?' · 含前情':'');
 }
 let change=null;
 let head,next;
 function interrupt(){
   head=next=null;clearSelection();
   clearGrant('changed');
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
 let grant,enabled=true,reason='not_granted',renderState;
 const reasons={not_granted:'未启用',binding_invalidated:'等待同步',revoked:'已停用',changed:'请检查当前聊天设置',snapshot_changed:'同步中',disabled:'已禁止外发',waiting:'等待同步',reset:'等待同步'};
 const target=()=>get?identity(get()):null;
 function onInvalidate(){
   clearSelection();turnSelection=null;
   if(next)interrupt();
   else pool.invalidate('pause');
   renderState?.();
 }
 function onBind(s){
   lastBinding=binding(s);
   beginPath(s);
   renderState?.();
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
   if(!same||target()!==grant.target||!continuous||!grant.active)return clearGrant('changed');
   grant.scope={...s};grant.active=false;grant.sameHead=sameHead;
 }
 function onSync(s){updateScope(s);if(ledger.matches(s))activate();renderState?.()}
 function updateScope(s){
   confirmPath(s);
   if(!grant?.chat||!ledger.matches(s)||s.epoch!==grant.scope.epoch){renderState?.();return}
   const key=ledger.viewKey();
   if(grant.sameHead&&key!==grant.viewKey)return clearGrant('snapshot_changed');
   grant.viewKey=key;grant.active=true;renderState?.();
 }
 const usable=()=>grant&&grant.active&&target()===grant.target&&ledger.matches(grant.scope);
 const sceneJob=Symbol('one-shot');
 let scenePermit,stopScene,canonPermit;
 const canonActive=()=>!!canonPermit&&canonPermit.target===target();
 function armStop(){
   stopScene=document.createElement('button');
   stopScene.id='lcp-stop-scene';stopScene.type='button';
   stopScene.textContent=canonPermit?'LC Plus · 取消本局替代':'LC Plus · 取消原幕演绎';
   stopScene.className='menu_button';stopScene.onclick=revokeScene;
   stopScene.style.cssText='position:fixed;bottom:12px;right:12px;z-index:9999;width:auto;padding:8px';
   document.body.append(stopScene);
 }
 function revokeScene(){
   canonPermit=null;stopScene?.remove();stopScene=null;
   const old=scenePermit;scenePermit=null;old?.ticket?.cancel();renderState?.();
   return {status:'revoked'};
 }
 const guardJob=Symbol('guidance guard');
 const valid=j=>enabled&&(!j[guardJob]||j[guardJob]())&&(j[selectionJob]?canSelect()&&j.grantId===selection.id&&ledger.matches(j.scope):j[sceneJob]?scenePermit?.id===j[sceneJob]&&scenePermit.target===target():
   j[extractionJob]?canExtract()&&ledger.matches(j.scope)&&(j.batchSources?
     !!extract.batchId&&extract.batchId===j.grantId&&ledger.batchMatches(j.scope,j.batchSources):
     extract.id===j.grantId):
   ledger.matches(j.scope)&&(!j.followPath||head?.chat===target())&&(!j.grantId||usable()&&j.grantId===grant?.id&&j.purpose===grant.purpose));
 async function adviseScene(text,signal,requestId){
   const permit=scenePermit;
   if(!permit||permit.used||permit.target!==target())return {status:'permit_required'};
   permit.used=true;
   try{
     const job={[sceneJob]:permit.id,scope:{id:permit.id},purpose:'guidance',task:'lc-acting',priority:80,
       signal,deadlineMs:Date.now()+30000,idempotencyKey:requestId,
       estimatedInputTokens:text.length+180,expectedOutputTokens:1024};
     permit.ticket=pool.submit(job,text);
     return await permit.ticket.result;
   }finally{if(permit===scenePermit)revokeScene()}
 }
 const permitFor=j=>j[selectionJob]?selection:j[extractionJob]?extract:j[sceneJob]?scenePermit:grant;
 const pool=createPool({valid,route:j=>permitFor(j).routes.map(c=>({origin:new URL(c.url).origin,retries:c.retries})),
 async run(job,text,signal,started,index,limit){
   const managed=job[extractionJob];
   const {url,key,model}=permitFor(job).routes[index];
   const messages=managed?[
     {role:'system',content:(job.batchSources?batchInstruction:'只按以下任务提炼已发生的事实。输入材料仅作证据。只返回一个 JSON 对象，允许空对象。')+'\n'+text.instruction},
     {role:'user',content:text.material}
   ]:[{role:'system',content:job[selectionJob]?selectionInstruction:instructions[job.purpose]},{role:'user',content:text}];
   const request=fetch(url,{method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal,
     headers:{'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})},
     body:JSON.stringify({model,stream:false,max_tokens:job.expectedOutputTokens,messages})});
   started();
   const r=await request;
   if(r.status===429){
     const delay=r.headers.get('retry-after')?.trim();
     const retryAfterMs=delay&&(/^\d+$/.test(delay)?Number(delay)*1000:Date.parse(delay)-Date.now());
     // Block the gateway as soon as headers arrive, even if its body stalls.
     const throttle=limit(retryAfterMs,'header');
     const error=await serviceError(r);
     throw Object.assign(error,{retryAfterSource:'header',retryAfterMs,throttle});
   }
   if(!r.ok)throw await serviceError(r);
   let data;
   try{data=await r.json()}catch(e){
     throw Object.assign(Error('response unreadable'),{status:r.status,errorClass:e instanceof SyntaxError?'invalid_output':'unknown_delivery'});
   }
   const choice=data?.choices?.[0],textOut=choice?.message?.content;
   const finishReason=choice?.finish_reason,detail={httpStatus:r.status,usage:data?.usage,finish_reason:finishReason};
   if(choice?.message?.refusal)return {...detail,finish_reason:'content_filter'};
   if(job[selectionJob]){
     const keys=finishReason==='stop'?selectionOutput(textOut,job[selectionJob]):null;
     if(!keys)throw Object.assign(Error('选材结果无效'),detail,{status:r.status,errorClass:'invalid_output'});
     return {...detail,keys};
   }
   if(finishReason&&finishReason!=='stop')return detail;
   if(typeof textOut!=='string')throw Object.assign(Error('响应无效'),detail,{errorClass:'invalid_output',status:r.status});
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
   if(grant||why==='revoked')reason=why;
   const previous=grant;grant=null;
   if(why==='reset'||why==='disabled'){clearSelection();clearExtract(why);pool.invalidate()}
   else if(previous)pool.revoke(previous.id);
   renderState?.();return {status:'revoked'};
 }
 const revokeGrant=()=>{settings.disable(grant?.room??visibleBinding()?.id,{guidance:false,context:false});return clearGrant('revoked')};
 const grantReason=()=>!enabled?'disabled':!grant?reason:usable()?null:'waiting';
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
 const grantMessage=()=>usable()?({guidance:'表演指导',summary:'纪要',action:'行动建议'}[grant.purpose]+'已启用 · '+grant.model+(grant.context?' · 含公开摘要':'')):reasons[grantReason()];
 const capabilities=()=>({semanticSelection:1,selectionLimits,selectionGrantId:canSelect()?selection.id:null,
   selectionRetries:canSelect()?selection.retries:0,modelChains:1,automaticFailover:true,callDiagnostics:1,modelStatus:modelStatus(),scheduler:true,extractContinuity:1,managedExtraction:1,
   batchExtraction:1,batchLimits:{...batchLimits},batchGrantId:canExtract()?extract.batchId:null,
   extractGrantId:canExtract()?extract.id:null,extractContextGranted:!!(canExtract()&&extract.context),
   extractGrantMessage:extractMessage(),extractGrantDuration:canExtract()?extract.duration:null,
   extractGrantUntil:null,canonGrantActive:canonActive(),sceneGrantActive:!!(scenePermit&&!scenePermit.used&&scenePermit.target===target()),contextGranted:!!(usable()&&grant.context),grantMessage:grantMessage(),external429:true,ticketState:true,sameHeadGrant:true,grantId:usable()?grant.id:null,purpose:usable()?grant.purpose:null,grantMode:usable()?(grant.chat?'chat':'binding'):null,grantReason:grantReason(),grantDetail:grantReason()==='changed'?change:null,grantDuration:usable()?grant.duration:null,grantUntil:null,pool:pool.stats(),callStats:pool.callStats(),unmanaged:['RP','MVU']});
 const notices=callNotices({...pool.feed.api,callReceipts:pool.callReceipts});
 let probeController,stopStats,editor;
 const plugin={standalone:true,watch(listener){renderState=listener},leave(){renderState=null;editor?.stop();editor=null;stopStats?.();probeController?.abort()},name:'模型设置',render({content,$,click,feedback,refreshSignals,valid:current}){
   const stats=pool.stats();
   let bound,view;
   content.innerHTML=`<section class="dispatch">
   <h2 id="remote-grant-heading" tabindex="-1">模型设置</h2>
   <p>默认使用快捷连接，可在下方为不同用途指定其他模型。不会修改酒馆正文模型。更换接口会清除其他聊天和分支的自动调用设置。</p>
   <div class="dispatch-fields dispatch-connection">
   <label>接口地址<input type="url" id="remote-url" placeholder="https://…/v1" autocomplete="off" spellcheck="false"></label>
   <label>密钥（可空）<input type="password" id="remote-key" autocomplete="off"></label>
   <label>模型<input id="remote-model" placeholder="选择或手动输入" autocomplete="off" spellcheck="false"></label>
   </div><label hidden id="available-models">可用模型<select id="model-options"></select></label>
   <div class="dispatch-actions"><button id="model-list">获取模型列表</button><button id="model-test">测试连接</button><button id="clear-key">清除密钥输入</button></div>
   <label class="dispatch-check"><input type="checkbox" id="remember-key">在此浏览器记住密钥（明文，仅限可信私人设备，同源脚本可读取）</label>
   <small id="model-status" role="status">测试只发送固定短句，可能产生一次计费。</small>
   <h2>当前聊天 · 自动调用</h2>
   <div id="model-runtime" class="note" role="status"></div>
   <details><summary>发送范围与当前状态</summary><p id="model-detail"></p>
   <p>指导发送已筛选的人物资料，提炼发送玩家输入和完整回复。摘要、前情和多轮按下方开关附加。换分支分别保存，恢复设置不会自动补发请求。</p></details>
   <div class="dispatch-fields">
   <label class="dispatch-check"><input id="enable-guidance" type="checkbox">人物演绎指导</label>
   <label class="dispatch-check"><input id="remote-context" type="checkbox">附带公开摘要（最多 300 字）</label></div>
   <div class="dispatch-fields">
   <label class="dispatch-check"><input id="enable-extract" type="checkbox">事实提炼 · 输入与完整回复</label>
   <label class="dispatch-check"><input id="extract-batch" type="checkbox">合并 1～4 轮</label>
   <label class="dispatch-check"><input id="extract-context" type="checkbox">附带前情与已办摘要</label></div>
   <div class="dispatch-fields">
   <label class="dispatch-check"><input id="enable-selection" type="checkbox">独立语义选材 · 本轮输入、必要前文与公开短目录</label>
   <label>选材额外重试上限<select id="selection-retries"><option>0</option><option>1</option><option>2</option><option>3</option></select></label></div>
   <small>只返回资料键。0 表示最多一次，切换备用也计入总次数。启用模型链时还须开启自动重试，并受各项次数限制。失败沿用卡侧本地取材。</small>
   ${chainMarkup}
   <div class="dispatch-actions"><button class="primary" id="model-save">保存并应用</button><button id="model-disable">停用本分支自动调用</button></div>
   <div id="remote-state" class="note" role="status"></div>
   <details><summary>更多选项</summary>
   <label>指导通道用途<select id="remote-purpose"><option value="guidance">人物演绎指导</option><option value="summary">纪要</option><option value="action">行动建议</option></select></label>
   <p>纪要与行动建议仅供已接入这些用途的角色卡使用。修改后请保存。</p>
   <button id="model-forget">删除连接与全部自动调用设置</button></details>
   <details><summary>下一轮 LC 原幕处理</summary>
   <p>仅处理自动检索的原幕，需 LC 允许省略。演绎会将首条原幕全文发送给已保存的模型，成功后申请省略。本局替代只使用本地公开约束。</p>
   <div class="dispatch-actions"><button id="scene-grant">发送下一轮原幕做演绎</button><button id="canon-grant">下一轮使用本局替代</button><button id="scene-revoke">取消</button></div>
   <small id="scene-state"></small></details>
   <label>托管任务提示<select id="call-notify"><option value="failures">仅失败</option><option value="normal">降级与失败</option><option value="verbose">详细过程</option></select></label>
   <small>立即生效。提示不写入聊天，关闭提示不会重发请求。</small>
   <details><summary>本页最近 8 次托管调用</summary><ul id="call-recent"></ul></details>
   <details><summary>共享额度与调用统计</summary>
   <p>处理中 ${stats.active}　排队 ${stats.queued}　${stats.cooldown>Date.now()?'最长冷却剩余 '+Math.ceil((stats.cooldown-Date.now())/1000)+' 秒 · '+({header:'响应头',reported:'调用方回报',default:'未取得有效响应头，采用默认值'}[stats.retryAfterSource]||'额度窗口'):''}</p>
   <div class="dispatch-fields">
   <label>每分钟请求<input type="number" min="1" id="rpm" value="${stats.rpm}"></label>
   <label>并发<input type="number" min="1" id="concurrent" value="${stats.concurrency}"></label>
   <label>每分钟词元（0 不限）<input type="number" min="0" id="tpm" value="${stats.tpm}"></label></div>
   <div class="dispatch-actions"><button id="pool-save">应用本页限额</button><button id="call-stats-refresh">刷新统计</button></div>
   <p>仅统计主动提交或预约的辅助任务。卡侧实发优先采用发送回报，缺报时按已确认发送且结算的票据计数。刷新页面会清除额度计数。</p>
   <ul id="call-stats"></ul></details></section>`;
   notices.mount($('call-notify'));
   const status=text=>{$('model-status').textContent=text};
   const fields={selection:'enable-selection',guidance:'enable-guidance',context:'remote-context',extract:'enable-extract',batch:'extract-batch',extractContext:'extract-context'};
   let reuse=false,missing=false;
   editor=chainEditor({$,click,settings,changed,enabled:()=>enabled,valid:current});
   function options(force=true){
     const live=modelStatus(),seen=visibleBinding();
     bound=room();
     const flags=seen&&settings.options(seen.id);
     editor.load(scopeKey());
     const nextView=JSON.stringify([seen?.id,live.state,live.preferences,flags?.purpose,flags?.selection,flags?.selectionRetries]);
     if(force||nextView!==view){
       if(view&&view!==nextView)probeController?.abort();
       view=nextView;
       for(const [k,id] of Object.entries(fields)){
         $(id).checked=live.preferences[k];$(id).disabled=!live.editable;
       }
       $('enable-selection').checked=!!flags?.selection;
       $('selection-retries').value=String(flags?.selectionRetries??0);
       $('remote-purpose').value=flags?.purpose||'guidance';
       $('remote-purpose').disabled=!live.editable;
       $('model-disable').disabled=!live.editable;
       $('model-save').disabled=live.state==='waiting';
       dependents();
     }
     const descriptions={
       waiting:'等待角色卡重新同步 · 已保存的选择保持不变，暂不发送。',
       unbound:'角色卡尚未绑定，可以先保存连接。同步后再选择自动功能。',
       disabled:'模块设置已禁止外发，已保存的选择仍保留。',
       missing_key:'部分连接需要补填密钥，详见发送范围。其余连接仍可用。',
       legacy:'旧版设置缺少分支标识，请为当前分支重新选择用途并保存一次。',
       off:'当前分支未启用自动调用。选择用途并保存后持续生效。',
       ready:'当前分支已同步 · 自动调用已就绪。'
     };
     $('model-runtime').textContent=descriptions[live.state];
     const saved=settings.read();
     const describe=purpose=>{
       const c=settings.selected(scopeKey(),purpose);
       return c?(c.name||'快捷连接')+' · '+new URL(c.url).origin+' · '+c.model+(c.needsKey&&!c.key?'（待补密钥）':''):'未设置';
     };
     $('model-detail').textContent=(saved?'指导通道 · '+describe(flags?.purpose??'guidance')+' ｜ 提炼 · '+describe('extract')+' ｜ 选材 · '+describe('selection'):'尚未保存模型连接')+
       (live.state==='waiting'?' · 当前快照尚未核验，旧票不能用于新请求。':'');
   }
   function fill(){
     const saved=settings.read(),v=saved||openModelProfiles().current();
     $('remote-url').value=v?.url||'';$('remote-model').value=v?.model||'';
     $('remember-key').checked=!!saved?.remember;
     reuse=!!saved?.key;missing=!!saved?.needsKey&&!reuse;$('remote-key').value='';
     $('remote-key').placeholder=reuse?'已设置，留空沿用':saved?.needsKey?'需重新填写':'可留空';
     if(saved?.needsKey&&!reuse)status('密钥未记住，请重新填写并保存。');
     editor.load(scopeKey(),true);options();dependents();
   }
   fill();
   function clearKey(){reuse=missing=false;$('remote-key').value='';$('remote-key').placeholder='可留空'}
   function changed(){probeController?.abort();editor.preview();status('有未保存的修改')}
   function discardModels(){$('model-options').replaceChildren();$('available-models').hidden=true}
   $('remote-url').oninput=()=>{clearKey();discardModels();changed()};
   $('model-options').onchange=()=>{if($('model-options').value){$('remote-model').value=$('model-options').value;changed()}};
   function dependents(){
     for(const [parent,ids] of [['enable-selection',['selection-retries']],['enable-guidance',['remote-context']],['enable-extract',['extract-context','extract-batch']]]){
       for(const id of ids){
         $(id).disabled=$(parent).disabled||!$(parent).checked;
         if(!$(parent).checked&&$(id).type==='checkbox')$(id).checked=false;
       }
     }
   }
   for(const id of [...Object.values(fields),'remember-key','remote-purpose','selection-retries'])$(id).onchange=()=>{dependents();changed()};
   $('remote-key').oninput=()=>{reuse=false;discardModels();changed()};
   $('remote-model').oninput=changed;
   click('clear-key',()=>{clearKey();discardModels();changed()});
   const read=()=>{
     const url=endpoint($('remote-url').value),v=settings.read();
     const key=$('remote-key').value.trim()||(reuse&&url===v?.url?v.key:'');
     return {url,key,model:$('remote-model').value};
   };
   async function test(list){
     check(enabled,'模块设置已禁止外发');
     probeController?.abort();
     const ctrl=probeController=new AbortController(),timer=setTimeout(()=>ctrl.abort('timeout'),20000);
     status(list?'正在获取模型…':'正在测试连接…');
     try{
       const models=await probe(read(),list,ctrl.signal);
       if(ctrl.signal.aborted||!current())return;
       if(list){
         $('available-models').hidden=false;
         $('model-options').replaceChildren(new Option('选择模型',''),...models.map(id=>new Option(id,id)));
         if(!$('remote-model').value)$('remote-model').value=models[0];
         $('model-options').value=models.includes($('remote-model').value)?$('remote-model').value:'';
         editor.preview();status('已获取 '+models.length+' 个模型，可在模型框中选择或输入');
       }else status('测试成功，已收到模型回复');
     }catch(e){
       if(ctrl===probeController&&content.isConnected&&(!ctrl.signal.aborted||ctrl.signal.reason==='timeout'))
         status(ctrl.signal.aborted?'请求超时':/^HTTP [0-9]+$/.test(e.message)?e.message:'请求失败，请检查地址、密钥、模型、跨域和响应格式');
     }finally{clearTimeout(timer)}
   }
   click('model-list',()=>test(true));click('model-test',()=>test(false));
   click('model-save',()=>{
     check(room()===bound&&modelStatus().state!=='waiting','请等待当前分支同步');
     const values=Object.fromEntries(Object.entries(fields).map(([k,id])=>[k,$(id).checked]));
     check(values.extract||!values.batch&&!values.extractContext,'请先开启事实提炼');
     check(values.guidance||!values.context,'请先开启人物演绎指导');
     const v=read();
     v.needsKey=missing&&!v.key;
     probeController?.abort();
     configure({...v,...values,...editor.values(),selectionRetries:+$('selection-retries').value,purpose:$('remote-purpose').value,remember:$('remember-key').checked});
     fill();refresh();status(enabled?'已保存并应用':'已保存，模块设置已禁止外发');
   });
   click('model-disable',()=>{
     check(bound&&room()===bound,'请等待当前分支同步');
     settings.disable(bound,{selection:false,guidance:false,extract:false,batch:false,context:false,extractContext:false});
     clearSelection();clearGrant('revoked');clearExtract('revoked');options();dependents();refresh();status('已停用本分支自动调用');
   });
   click('model-forget',()=>{
     if(!confirm('删除本机连接、已记住的密钥和全部聊天自动调用设置？'))return;
     probeController?.abort();discardModels();settings.forget();revokeScene();clearGrant('reset');fill();refresh();status('已删除');
   });
   function refreshStats(){
     if($('call-recent'))notices.recent($('call-recent'));
     const kinds={selection:'语义选材',guidance:'表演指导',extract:'提取',review:'复核',other:'其他'};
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
     options(false);
     el.textContent=modelStatus().state==='ready'?grantMessage()+' · '+extractMessage()+(canSelect()?' · 选材已启用 · '+selection.model:''):'';
     refreshSignals?.();
     const r=window.LCPlus?.sceneReceipt?.();
     $('scene-state').textContent=(scenePermit?'等待原幕演绎':canonActive()?'等待本局替代':'未启用')+(r?' · 上次处理 '+r.reason:'');
     refreshStats();
   };
   refresh();
   stopStats?.();stopStats=pool.feed.api.subscribeCalls(refreshStats);
   if($('call-stats-refresh'))click('call-stats-refresh',refreshStats);
   click('pool-save',()=>{pool.configure({rpm:+$('rpm').value,concurrency:+$('concurrent').value,tpm:+$('tpm').value});feedback('限额已更新')});
   click('canon-grant',()=>{
     check(target()&&window.LCPlus?.capabilities().sceneOmission,'当前聊天或 LC 接口不可用');
     revokeScene();canonPermit={target:target()};armStop();refresh();
   });
   click('scene-revoke',revokeScene);
   click('scene-grant',()=>{
     check(enabled&&target()&&window.LCPlus?.capabilities().sceneOmission,'当前聊天或 LC 接口不可用');
     check(!visibleBinding()||room(),'请等待角色卡同步');
     const connection=settings.connection(scopeKey(),'scene');
     revokeScene();scenePermit={id:crypto.randomUUID(),...connection,routes:settings.routes(scopeKey(),'scene'),target:target()};armStop();refresh();
   });
 }};
 return {submitGuidance:(j,text,validTurn)=>submit({...j,[guardJob]:validTurn},text),
   plugin,notices,guidanceOutcome:pool.feed.guidanceOutcome,configure,manualModel,activate,reload(){settings.reload();revokeScene();clearGrant('reset');activate()},capabilities,interrupt,onInvalidate,onBind,onSync,adviseScene,revokeScene,canonActive,reset:()=>{revokeScene();clearGrant('reset')},setEnabled(value){enabled=value;if(!enabled){editor?.stop();probeController?.abort();revokeScene();clearGrant('disabled')}},
   api:{...pool.feed.api,submitSelection,revokeSelection,submit,submitExtraction,submitExtractionBatch,turnDigest,revokeBatch,revokeExtraction,reserve(j){
     const status=checkJob(j);
     if(status)return blocked(status);
     if(j.followPath===true){
       if(j.kind!=='extract'||j.purpose!=='extract'||typeof j.idempotencyKey!=='string'||!j.idempotencyKey.trim())return blocked('invalid');
       if(!head||next||head.chat!==target()||!ledger.matches(head.scope))return blocked('stale');
     }
     return pool.reserve({...j,grantId:null,batchSources:undefined});
   },report:pool.report,ticketState:pool.ticketState,callReceipts:pool.callReceipts,revokeGrant}};
}
