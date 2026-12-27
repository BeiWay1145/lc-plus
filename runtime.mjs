import {createRanking} from './ranking.mjs';
import {policiesFor} from './sections.mjs';
import {rankCandidates,selectionKey} from './selection.mjs';
import {fitFacts} from './key-facts.mjs';
import {identity} from './publication.mjs';
import {clean,check,anchor,openStore,uid} from './journal.mjs';
import {parseAdvice,makeInput} from './acting.mjs';
import {html} from './book.mjs';

export const settingsKey='lcplus.modules.13';
const modules={scene:'场景注入',recall:'事件召回',guidance:'指导注入',actions:'行动建议'};
const defaults={scene:true,recall:true,guidance:true,actions:false};
const room=s=>JSON.stringify([s.worldId,s.lineageId,s.instanceId,s.branchId]);
const policy=s=>JSON.stringify([room(s),s.permissionRevision]);
export function createRuntime({isQuiet,ledger,dispatch,guidance,get,checkPrompt,reset=()=>{}}){
 const ranking=createRanking({ledger,settings:effectiveSettings,target:()=>identity(get()),isQuiet});
 let grant,seq=0;
 const drafts=new Map(),used=new Set(),receipts=new Map();
 const keys=()=>['global','card:'+get().characters?.[get().characterId]?.avatar,'chat:'+identity(get())];
 function read(){
   try{return JSON.parse(localStorage.getItem(settingsKey)||'{}')||{}}
   catch{return {global:{emergency:true,forbid:true}}}
 }
 function effectiveSettings(){
   const data=read(),layers=keys().map(k=>data[k]||{}),out={...defaults};
   const names=['global','card','chat'],sources=Object.fromEntries(Object.keys(modules).map(k=>[k,'default']));
   layers.forEach((layer,i)=>{for(const k in modules)if(['on','off'].includes(layer[k])){
     out[k]=layer[k]==='on';sources[k]=names[i];
   }});
   out.emergency=!!layers[0].emergency;
   out.remote=!out.emergency&&!layers.some(l=>l.forbid);
   if(out.emergency)for(const k in modules){out[k]=false;sources[k]='emergency'}
   const forbiddenBy=names.filter((_,i)=>layers[i].forbid);
   sources.remote=out.emergency?'emergency':forbiddenBy[0]??'default';
   sources.emergency=out.emergency?'global':'default';
   return {...out,sources,forbiddenBy};
 }
 function revokeTurns(){seq++;grant=null;used.clear();guidance.clear();return {status:'revoked'}}
 function bind(s){
   const r=ledger.bind(s);
   if(grant&&r.status==='bound'&&(grant.room!==policy(s)||grant.target!==identity(get())))revokeTurns();
   return r;
 }
 function changed(){ranking.reset();revokeTurns();dispatch.setEnabled(effectiveSettings().remote);reset()}
 function events(scope,q){
   if(!effectiveSettings().recall)return {status:'disabled',items:[],refs:[]};
   return ledger.recall(scope,q);
 }
 function accessible(scope){
   return events(scope,{viewerId:'player',purpose:'review',asOf:Number.MAX_SAFE_INTEGER,publicOnly:true,budget:6000});
 }
 function pendingCorrections(s){
   if(!ledger.matches(s)||!effectiveSettings().recall)return [];
   return structuredClone([...drafts.values()].filter(d=>d.room===room(s)&&d.permission===s.permissionRevision));
 }
 function proposeCorrection(s,p){
   if(!ledger.matches(s))return {status:'stale'};
   const source=accessible(s).refs.find(x=>x.eventId===p.eventId);
   if(!source||source.revisionId!==p.expectedRevisionId)return {status:'conflict'};
   try{
     const patch=p.patch?.revoke===true?{revoke:true}:{text:clean(p.patch.text,600)};
     const prior=pendingCorrections(s).find(d=>d.eventId===p.eventId&&d.commitId===s.commitId&&d.status==='pending');
     if(prior)return {status:'conflict',id:prior.id};
     const d={id:uid(),room:room(s),permission:s.permissionRevision,commitId:s.commitId,source:source.source,eventId:p.eventId,
       expectedRevisionId:p.expectedRevisionId,patch,status:'pending'};
     drafts.set(d.id,d);
     return {id:d.id,status:d.status};
   }catch{return {status:'invalid'}}
 }
 function ackCorrection(s,id,r){
   const d=drafts.get(id);
   if(!effectiveSettings().recall||!ledger.matches(s)||!d||d.room!==room(s)||d.permission!==s.permissionRevision)return {status:'stale'};
   if(r.status==='committed'){
     const ref=ledger.revision(s,d.eventId);
     if(!effectiveSettings().recall||s.commitId===d.commitId||r.commitId!==s.commitId||
       (!ref||(d.patch.revoke?!ref.revoked:ref.revoked||ref.revisionId!==r.revisionId||ref.previousRevisionId!==d.expectedRevisionId)))return {status:'needSnapshot'};
     drafts.delete(id);receipts.set(policy(s),s.commitId);return {status:'committed'};
   }
   d.status=r.status==='rejected'?'rejected':'conflict';
   return {status:d.status};
 }
 const previews=new Map();
 function previewGuidance(s,q={}){
   return prepare(s,{...q,generationId:'preview',owner:'card',guardId:undefined,
     publicContext:undefined,grantId:undefined,previewId:undefined},true);
 }
 async function prepare(s,q,preview=false){
   const settings=effectiveSettings(),owner=q?.owner??'card',inject=owner==='lcp';
   let match={};
   const supplied=q?.publicContext!==undefined;
   const receipt=supplied||q?.contextPolicy!==undefined?{
     provided:supplied,included:false,sent:false,chars:typeof q?.publicContext==='string'?Array.from(q.publicContext).length:0,
     reason:supplied?'local_only':'not_provided'
   }:null;
   const report=()=>receipt?{contextReceipt:{...receipt}}:{};
   const none=(status,reason=status)=>{
     if(receipt){
       if(['quiet','cancelled','stale','timeout','invalid'].includes(status))receipt.reason=status;
       else if(status==='empty'&&!receipt.included&&['no_match','overlap','budget'].includes(reason))receipt.reason='no_material';
     }
     return {status,reason,text:'',refs:[],...match,...report()};
   };
   if(q?.generationType==='quiet'||isQuiet?.())return none('quiet');
   if(q?.generationType&&!['normal','swipe','regenerate'].includes(q.generationType))return none('disabled','unsupported_generation');
   const interrupted=()=>q?.signal?.aborted?'cancelled':q?.deadlineMs<=Date.now()?'timeout':null;
   if(interrupted())return none(interrupted());
   if(!settings.recall||!settings.guidance)return none('disabled');
   if(!ledger.matches(s))return none('stale');
   if(!['lcp','card','none'].includes(owner)||!q?.generationId||!Number.isFinite(q.asOf))return none('invalid');
   if((q.eventsEnabled!==undefined&&typeof q.eventsEnabled!=='boolean')||
       (q.reserveAdvice!==undefined&&(!Number.isSafeInteger(q.reserveAdvice)||q.reserveAdvice<0||q.reserveAdvice>3600)))return none('invalid');
   if(q.target!==undefined&&!['rp','guidance'].includes(q.target))return none('invalid','invalid_section_policy');
   // The request object belongs to the card. Pin the binding and selection across awaits.
   const segmented=q.sectionPolicy!==undefined,personal=q.memoryView==='personal';
   if(q.memoryView!==undefined&&(!personal||q.target!=='guidance'||q.autoFocus||
     !Array.isArray(q.focus)||q.focus.length!==1||q.focus[0]==='player'||!Array.isArray(q.audience)||
     (q.viewerId!==undefined&&q.viewerId!==q.focus[0])||
     q.publicContext!==undefined))return none('invalid','invalid_perspective');
   if(personal&&q.eventIds!==undefined&&(!Array.isArray(q.eventIds)||q.eventIds.some(x=>typeof x!=='string'||!x.trim())))
     return none('invalid','invalid_event_scope');
   if(q.favorites!==undefined&&(!Array.isArray(q.favorites)||q.favorites.length>1024||
     (q.favorites.length&&!Array.isArray(q.audience))))return none('invalid','invalid_favorites');
   const pinned=segmented||personal||q.favorites!==undefined;
   let selection;
   if(pinned){
     s={...s};
     try{selection=selectionKey(q)}catch{return none('invalid','invalid_section_policy')}
   }
   const selectionChanged=()=>{
     if(!pinned)return false;
     try{return selectionKey(q)!==selection}catch{return true}
   };
   if(q.previewId!==undefined){
     const saved=previews.get(q.previewId);
     if(!saved||!ledger.matches(saved.scope)||saved.target!==identity(get())||saved.key!==(selection??selectionKey(q))||
       (owner!=='card'&&!(segmented&&owner==='none'))||saved.until<=Date.now())return none('stale','preview_stale');
   }
   if(q.target==='rp'&&(q.grantId||q.publicContext!==undefined))return none('invalid','target_mismatch');
   const {guardId,generationId}=q;
   const guardFailure=()=>{
     if(guardId===undefined)return null;
     if(q.guardId!==guardId||q.generationId!==generationId)return 'prompt_stale';
     const guard=checkPrompt?.(guardId);
     return guard?.status==='ambiguous'?'prompt_ambiguous':guard?.status==='claimed'&&guard.generationId===generationId?null:'prompt_stale';
   };
   if(guardFailure())return none('stale',guardFailure());
   if(q.fullScene)return none('disabled','full_scene_removed');
   let context=q.publicContext;
   if(q.contextPolicy!==undefined&&!['strict','optional'].includes(q.contextPolicy)||
     q.contextBudget!==undefined&&(!Number.isInteger(q.contextBudget)||q.contextBudget<0||q.contextBudget>300))
     return none('invalid','invalid_context_policy');
   if(supplied){
     if(typeof context!=='string'||!context.trim()||receipt.chars>300)return none('invalid','invalid_context');
     // Only the card may add public context to a claimed generation. Optional
     // omission never relaxes guard, audience or personal-memory restrictions.
     const caps=dispatch.capabilities?.();
     const optional=q.contextPolicy==='optional';
     const allowed=owner==='card'&&q.guardId&&settings.remote&&q.grantId&&caps?.contextGranted&&
       caps.grantId===q.grantId&&(!caps.purpose||caps.purpose==='guidance');
     if(!allowed){
       receipt.reason='not_authorized';
       if(!optional||owner!=='card'||!q.guardId)return none('disabled','context_permit_required');
       context=undefined;
     }else if(receipt.chars>(q.contextBudget??300)){
       receipt.reason='budget';
       context=undefined;
     }
   }
   const auto=q.autoFocus===true,profiles=q.profileIds??[],max=q.maxFocus??2;
   if(!Number.isInteger(max)||max<1||max>4||!Array.isArray(profiles)||profiles.length>(auto?64:4)||
     profiles.some(p=>typeof p?.id!=='string'||!p.id||typeof p.version!=='string'||!p.version)||
     new Set(profiles.map(p=>p.id)).size!==profiles.length||
     (q.topic!==undefined&&typeof q.topic!=='string')||
     [q.providedFactIds,q.placeIds,q.eventIds].some(v=>v!==undefined&&(!Array.isArray(v)||v.some(x=>typeof x!=='string'))))return none('invalid');
   if(q.budget!==undefined&&(!Number.isSafeInteger(q.budget)||q.budget<0))return none('invalid');
   if(!auto&&(!Array.isArray(q.focus)||q.focus.length>4||!q.focus.length))return none('invalid');
   const audience=q.audience;
   if(audience!==undefined&&(!Array.isArray(audience)||audience.length>64||
      audience.some(row=>typeof row?.actorId!=='string'||!row.actorId.trim()||/[\r\n]/.test(row.actorId)||
        !Array.isArray(row.eventIds)||row.eventIds.some(id=>typeof id!=='string'||!id.trim())||
        new Set(row.eventIds).size!==row.eventIds.length)||
      new Set(audience.map(row=>row.actorId)).size!==audience.length||
      !auto&&q.focus.some(id=>!audience.some(row=>row.actorId===id))))return none('invalid','invalid_audience');
   let policies;
   try{policies=policiesFor(q,profiles)}catch{return none('invalid','invalid_section_policy')}
   const ranked=auto?ledger.choose(s,{...q,profileIds:profiles},policies):[];
   const focus=auto?ranked.map(p=>p.id):[...new Set(q.focus)];
   if(!preview&&!focus.length)return {...none('empty','no_match'),focus};
   const permit=grant,stamp=identity(get()),turn=JSON.stringify([s.epoch,s.commitId,q.generationId]);
   const allowed=()=>permit&&grant===permit&&permit.room===policy(s)&&permit.target===stamp&&
     permit.left>0&&focus.every(x=>permit.focus.includes(x));
   if(inject&&(!allowed()||used.has(turn)))return none('disabled',used.has(turn)?'already_prepared':'permit_required');

   const ticket=inject?++seq:seq;
   if(inject)guidance.clear();
   const {publicContext:originalContext,contextBudget:originalBudget,contextPolicy:originalPolicy}=q;
   const changedContext=()=>supplied&&(q.publicContext!==originalContext||q.contextBudget!==originalBudget||q.contextPolicy!==originalPolicy);
   const stale=()=>!ledger.matches(s)||changedContext()||selectionChanged()||ticket!==seq||stamp!==identity(get())||q.signal?.aborted||q.deadlineMs<=Date.now();
   if(stale())return none('stale');
   const excluded=new Map();
   const sectionExcluded=[];
   let budgetMiss=false,sectionOverlap=false;
   const exclude=row=>{
     if(row.reason==='budget')budgetMiss=true;
     if(row.reason==='overlap')sectionOverlap=true;
     if(preview)sectionExcluded.push(row);
   };
   const matchedActors=new Set();
   const skippedById=new Map(),refs=[],texts=[],ids=new Set(),facts=new Set(q.providedFactIds||[]);
   let remaining=Math.min(q.budget??(auto?800:focus.length*900),3600);
   const limit=remaining;
   const add=(text,ref)=>{
     const cost=Array.from(text).length+Number(texts.length>0);
     if(cost>remaining){
       budgetMiss=true;
       if(preview&&ref.eventId)excluded.set(ref.eventId,{eventId:ref.eventId,revisionId:ref.revisionId,reason:'budget'});
       return false;
     }
     texts.push(text);refs.push(ref);remaining-=cost;
     ref.factIds.forEach(id=>facts.add(id));return true;
   };
   for(const [index,actor] of focus.entries()){
     const before=refs.length,initial=remaining;
     const share=Math.floor(remaining/(focus.length-index));
     const p=profiles.find(p=>p.id===actor);
     const policy=policies.get(actor);
     const select=(available,diagnostics)=>p&&q.topic?ledger.habitat(s,p.id,p.version,q.topic,facts,policy,
       {available,newline:texts.length>0,exclude:diagnostics?exclude:undefined}):[];
     const hits=select(share,false);
     const reserve=(auto||policy)&&hits.length?Math.min(Math.floor(share/2),Array.from(hits[0].text).length+1):0;
     const data=q.eventsEnabled===false?{items:[]}:events(s,{diagnostics:preview,viewerId:actor,purpose:'guidance',publicOnly:true,asOf:q.asOf,
       memoryView:q.memoryView,favorites:q.favorites,framed:personal,audience,actorIds:audience||actor==='player'?undefined:[actor],placeIds:q.placeIds,eventIds:q.eventIds,providedFactIds:[...facts],topic:q.topic,relevantOnly:auto&&!ranked[index].named,budget:Math.min(600,Math.max(0,share-reserve-Number(texts.length>0)))});
     for(const row of data.budgetExcluded??[])excluded.set(row.eventId,row);
     if(data.status==='invalid')return none('invalid');
     if(data.reason==='budget')budgetMiss=true;
     for(const row of data.skipped??[])if(!ids.has(row.eventId))skippedById.set(row.eventId,row);
     data.items.forEach((item,i)=>{
       if(ids.has(item.eventId))return;
       const viewers=audience?ledger.viewers(s,item.eventId,focus,q.asOf,audience):null;
       const label=viewers?'【知情范围 '+viewers.map(id=>ledger.viewerLabel(s,id)).join('、')+'】':'';
       if(add(label+item.text,viewers?{...data.refs[i],viewers}:data.refs[i]))ids.add(item.eventId);
     });
     if(policy){
       // Re-evaluate after events: shared facts, prefixes and separators may have changed.
       const available=Math.max(0,share-(initial-remaining));
       for(const {text,ref} of select(available,true))add(text,ref);
     }else if(hits.length&&!hits[0].ref.factIds.some(id=>facts.has(id))){
       for(const {text,ref} of hits){
         if(auto&&index<focus.length-1&&Array.from(text).length>remaining/(focus.length-index))break;
         add(text,ref);
       }
     }
     if(refs.length>before&&actor!=='player')matchedActors.add(actor);
   }
   const skipped=[...skippedById.values()].filter(row=>!ids.has(row.eventId));
   if(preview){
     const previewId=uid(),material=limit-remaining,reserved=q.reserveAdvice??material;
     const pins=!personal&&q.keyFacts===true?ledger.selectedFacts(s,refs,focus,q.asOf,audience):[];
     const fitted=fitFacts('x'.repeat(reserved),pins,limit);
     for(const {eventId,revisionId} of skipped)excluded.set(eventId,{eventId,revisionId,reason:'overlap'});
     if(q.eventsEnabled!==false)for(const id of q.eventIds??[]){
       if(!excluded.has(id))excluded.set(id,{eventId:id,reason:'not_selected'});
     }
     for(const id of ids)excluded.delete(id);
     previews.set(previewId,{scope:{...s},target:stamp,key:selection??selectionKey(q),until:Date.now()+60000});
     if(previews.size>16)previews.delete(previews.keys().next().value);
     return {status:'success',previewId,focus,refs,excluded:[...excluded.values(),...sectionExcluded],
       keyFactRefs:fitted.keyFactRefs,keyFactSkipped:fitted.keyFactSkipped,
       budget:{limit,material,reserved,remaining:Math.max(0,limit-Array.from(fitted.text).length)}};
   }
   if(!refs.length)return {...none('empty',budgetMiss?'budget':(skipped.length||sectionOverlap)?'overlap':'no_match'),skipped};
   match={matchedPeople:matchedActors.size,matchedSources:refs.length,
     selection:ranked.map(({id,basis})=>({id,basis}))};
   const pins=!personal&&q.keyFacts===true&&owner!=='none'?ledger.selectedFacts(s,refs,focus,q.asOf,audience):[];
   let callId=null,text=texts.join('\n'),mode='local',fallbackReason=null;
   const input=makeInput(text,context);
   if(q.grantId&&!settings.remote){mode='local_fallback';fallbackReason='remote_disabled'}
   if(q.grantId&&owner!=='none'&&settings.remote&&dispatch.api.submit){
     const submit=dispatch.submitGuidance??dispatch.api.submit;
     const t=submit({scope:s,task:'guidance',purpose:'guidance',poolId:'default',priority:80,grantId:q.grantId,
       estimatedInputTokens:input.length+180,expectedOutputTokens:512,signal:q.signal,deadlineMs:q.deadlineMs??Date.now()+12000,
       idempotencyKey:turn},input,()=>!isQuiet?.()&&!guardFailure()&&!stale());
     if(context){
       receipt.included=!!t.id;
       receipt.reason=t.id?'included':'not_submitted';
     }
     callId=t.id??null;
     if(callId)match.ticketId=callId;
     const r=await t.result;
     if(context){
       const state=callId&&dispatch.api.callStatus?.(callId);
       receipt.sent=!!(r.started||state?.started||state?.everStarted);
       if(receipt.sent)receipt.included=true;
       if(receipt.included)receipt.reason='included';
     }
     if(isQuiet?.())return none('quiet');
     if(interrupted())return none(interrupted());
     if(guardFailure())return none('stale',guardFailure());
     if(stale()||r.status==='stale')return none('stale');
     if(['cancelled','timeout'].includes(r.status))return none(r.status);
     if(r.status==='no_change')return {...none('empty','no_change'),skipped};
     if(r.status==='success'){
       const parsed=parseAdvice(r.text,context?text+"\n"+context:text,500);
       if(parsed.reason||Array.from(parsed.text).length>(q.budget??3600)){mode='local_fallback';fallbackReason=parsed.reason??'budget'}
       else{text=parsed.text;mode='remote'}
     }else{mode='local_fallback';fallbackReason=r.status==='disabled'?'permit_required':r.status}
   }
   const adviceRequired=q.guidanceOnly===true||personal&&(inject||!!q.grantId)||(segmented&&owner!=='none'&&(q.grantId||inject&&q.target==='guidance'));
   if(adviceRequired&&mode!=='remote'){
     if(callId)dispatch.guidanceOutcome?.(callId,false,true);
     return none('empty',fallbackReason||'permit_required');
   }
   const details=q.keyFacts===true?fitFacts(text,pins,Math.min(q.budget??(auto?800:focus.length*900),3600)):null;
   if(details)text=details.text;
   if(inject){
     try{
       const src=await anchor(get(),q.generationType||'normal');
       if(interrupted())return none(interrupted());
       if(guardFailure())return none('stale',guardFailure());
       if(stale()||!allowed())return none('stale');
       guidance.approve(stamp,src.proof,openStore().raw,text,()=>ticket===seq&&ledger.matches(s)&&grant===permit&&effectiveSettings().guidance);
       used.add(turn);permit.left--;
     }catch{return none('unavailable')}
   }
   if(callId&&mode==='local_fallback')dispatch.guidanceOutcome?.(callId,true,true);
   return {status:'success',reason:'matched',...match,...report(),...details,skipped,focus,mode,fallbackReason,text:owner==='none'?'':text,refs,owner};
 }
 function suggestions(s,options){
   if(!ledger.matches(s)||!effectiveSettings().actions)return [];
   return options.filter(x=>x.allowed===true).slice(0,4).map(x=>({id:clean(x.id,80),label:clean(x.label,120)}));
 }
 const review={name:'卡侧记忆',standalone:true,render({content,$,click}){
   const {scope:s,status}=ledger.state();
   if(status!=='ready'||!effectiveSettings().recall){
     content.textContent='暂无有效卡侧快照，或召回已关闭。仅本机记录仍在经历页。';return;
   }
   const data=accessible(s);
   content.innerHTML=`<h2>卡侧已提交 · 公开纪要</h2><label>筛选人物 ID、地点 ID、事件或正文<input id="record-filter"></label>
   <p>最近 6000 字。修订草稿仅留本页，等待卡侧保存回执。刷新会丢弃未保存草稿。</p>
   <div class="note" id="review-status"></div><div id="card-records"></div>`;
   function draw(){
     const draftsNow=pendingCorrections(s);
     $('review-status').textContent=draftsNow.length?'待保存 '+draftsNow.length+' · 冲突 '+draftsNow.filter(x=>x.status==='conflict').length:receipts.get(policy(s))===s.commitId?'已随档保存':'未提交更正';
     $('card-records').replaceChildren();
     data.items.forEach((e,i)=>{
       const ref=data.refs[i],draft=draftsNow.findLast(d=>d.eventId===e.eventId);
       const line=document.createElement('div');line.className='item';
       line.innerHTML=`<small>${html([e.eventId,...e.actorIds,...e.placeIds,ref.source.locator].join(' · '))}</small>
       <p>${html(e.text)}</p><input maxlength="600" id="edit-text${i}" value="${html(draft?.patch.text??e.text)}">
       <button id="correct${i}">请求更正</button><button id="withdraw${i}">请求撤销</button><button id="locate${i}">定位来源</button>`;
       $('card-records').append(line);
       for(const revoke of [false,true])click((revoke?'withdraw':'correct')+i,()=>{
         const r=proposeCorrection(s,{eventId:e.eventId,expectedRevisionId:ref.revisionId,patch:{revoke,text:$('edit-text'+i).value}});
         if(r.status==='pending')draw();else $('review-status').textContent='来源已变化，请重新打开';
       });
       click('locate'+i,()=>{
         if(!ledger.matches(s)||!effectiveSettings().recall)return;
         window.dispatchEvent(new CustomEvent('lcplus:locate',{detail:structuredClone(ref.source)}));
         $('review-status').textContent='来源定位 · '+ref.source.locator+'（跳转需卡侧处理）';
       });
     });
   }
   draw();$('record-filter').oninput=()=>{for(const line of $('card-records').children)line.hidden=!line.textContent.includes($('record-filter').value)};
 }};
 const controls={name:'模块设置',standalone:true,render({content,$,click,feedback,refreshSignals}){
   content.innerHTML=`<h2>本设备模块设置</h2>
   <label>设置层级<select id="level"><option value="0">全局</option><option value="1">当前卡</option><option value="2">当前聊天</option></select></label>
   <div class="row">${Object.entries(modules).map(([k,v])=>`<label>${v}<select id="mod-${k}"><option value="inherit">继承</option><option value="on">开</option><option value="off">关</option></select></label>`).join('')}</div>
   <label><input type="checkbox" id="forbid">本层禁止所有 LCP 外发</label>
   <label><input type="checkbox" id="emergency">全局紧急停用注入、召回与外发</label>
   <button id="save-modules">保存模块设置</button>
   <details><summary>开发选项 · 人物评分预览</summary>
   <p>供卡侧联调，只比较已批准的摘要，不外发、不改变正文。两个开关立即生效，切换快照或保存模块设置后重新授权。</p>
   <label><input type="checkbox" id="rank-enable">允许当前快照预览评分</label>
   <label><input type="checkbox" id="rank-provider">允许模拟评分器处理候选</label>
   <div class="note" id="rank-stats"></div></details>
   <h2>公开纪要 · 限轮指导</h2><p>卡侧须在生成前调用 prepare。只允许当前分支和权限版本，仅控制写入正文的轮数。模型连接统一在「模型设置」中管理。</p>
   <label>焦点人物 ID（逗号分隔；player 表示公开全局）<input id="allow-focus" value="player"></label>
   <label>最多轮数<select id="allow-turns"><option>1</option><option>3</option><option>5</option></select></label>
   <button id="grant-turns">开启限轮注入</button> <button id="stop-turns">撤销</button><div id="permit" class="note"></div>`;
   ranking.mount($,feedback);
   const show=()=>$('permit').textContent=grant?'剩余 '+grant.left+' 轮 · '+grant.focus.join('、'):'未开启限轮注入';
   function fill(){
     const d=read(),layer=d[keys()[+$('level').value]]||{};
     for(const k in modules)$('mod-'+k).value=layer[k]||'inherit';
     $('forbid').checked=!!layer.forbid;$('emergency').checked=!!d.global?.emergency;show();
   }
   $('level').onchange=fill;fill();
   click('save-modules',()=>{
     const d=read(),key=keys()[+$('level').value];
     d[key]={forbid:$('forbid').checked};
     for(const k in modules)d[key][k]=$('mod-'+k).value;
     (d.global??={}).emergency=$('emergency').checked;
     localStorage.setItem(settingsKey,JSON.stringify(d));changed();dispatch.activate?.();show();refreshSignals?.();feedback('模块设置已保存');
   });
   click('grant-turns',()=>{
     const {scope,status}=ledger.state(),focus=$('allow-focus').value.split(/[,，]/).map(x=>clean(x.trim(),80));
     check(status==='ready'&&effectiveSettings().guidance&&effectiveSettings().recall&&focus.length<=4,'请先绑定有效快照并开启指导与召回');
     revokeTurns();grant={room:policy(scope),target:identity(get()),focus,left:+$('allow-turns').value};show();
   });
   click('stop-turns',()=>{revokeTurns();show()});
 }};
 return {review,controls,changed,revokeTurns,resetRanking:ranking.reset,api:{previewRanking:ranking.preview,rankingStats:ranking.stats,bind,effectiveSettings,recall:events,previewGuidance,rankCandidates,prepare:(s,q)=>prepare(s,q),proposeCorrection,pendingCorrections,ackCorrection,revokeTurns,suggestions}};
}
