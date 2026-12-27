import {shell,overview,manual,onboarding} from './book-view.mjs';
import {identity} from './publication.mjs';
import {branch,anchor,check,replay,record,unpack,openStore,saveStore,fork} from './journal.mjs';
export const html=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function download(name,obj){
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
export function mountBook(get,version,plugins=[],{openStudio,manualModel}={}){
 const themeKey='lcplus.book.theme';
 const pageKey='lcplus.book.page';
 let theme,lastPage=-1;
 try{
   const stored=Number(localStorage.getItem(pageKey)??-1);
   if(Number.isInteger(stored)&&stored>=0&&stored<=plugins.length)lastPage=stored;
 }catch{}
 const launcher=document.createElement('button');
 launcher.id='lcp-records';launcher.className='menu_button';launcher.style.width='fit-content';launcher.textContent='LC Plus · 本局档案';
 const link=document.createElement('link');link.rel='stylesheet';link.href=new URL('book.css',import.meta.url).href;
 document.head.append(link);
 document.querySelector('#extensions_settings')?.prepend(launcher);
 const open=(initial=lastPage)=>{
   const previous=document.getElementById('lcp-book');
   if(previous?.open){
     if(initial===6)previous.querySelector('#tab6')?.click();
     return;
   }
   // A rapid reopen can precede the queued native close event.
   if(previous){previous.onclose?.();previous.onclose=null;previous.remove()}
   const d=document.createElement('dialog');d.id='lcp-book';d.setAttribute('aria-label','LC Plus 本局档案');
   if(theme===undefined){
     try{theme=localStorage.getItem(themeKey)}catch{theme=null}
   }
   d.classList.toggle('dark',theme==='dark');
   const target=identity(get());
   const sameChat=()=>d.open&&target===identity(get())&&!get().isGenerating();
   let page=initial,serial=0,draftWorld;
   const $=id=>d.querySelector('#'+id);
   function feedback(msg){if($('feedback'))$('feedback').textContent=msg}
   const guarded=(valid,fn)=>async(...args)=>{
      try{check(valid(),'上下文已变化或生成中，请重新打开');await fn(...args)}
      catch(e){feedback(e.message)}
   };
   const go=async index=>{
     const restoreFocus=document.activeElement?.id;
     page=index;lastPage=index;
     try{localStorage.setItem(pageKey,String(index))}catch{}
     await render();
     if(!d.open)return;
     const trigger=restoreFocus&&$(restoreFocus);
     (trigger?.getClientRects().length?trigger:$('content'))?.focus({preventScroll:true});
   };
   const render=async(message='')=>{
     plugins.forEach(p=>p.leave?.());
     const run=++serial,c=get(),stamp=version(),modelPage=page===6;
     // Only the model panel follows a live binding. History writes keep their original stamp.
     const valid=()=>run===serial&&sameChat()&&(modelPage||stamp===version());
     const guard=fn=>guarded(valid,fn);
     const click=(id,fn)=>{$(id).onclick=guard(fn)};
     let state=window.LCPlus?.state(),caps=window.LCPlus?.capabilities()??{};
     let world=caps.cardHere&&state?.status==='ready'?state.scope.worldId:'';
     const cardText=world?'卡侧已接入 · '+world:'卡侧未同步';
     function unavailable(reason){
       d.innerHTML='<header>本局档案<button id="close-book">关闭</button></header><main><aside><strong id="card-status">'+html(cardText)+'</strong><p id="manual-status">本机手工档案暂不可用</p><button id="bind" disabled>创建手工档案</button><p role="alert" id="bind-error">'+html(reason)+'</p><p>模型调用 · '+html(caps.grantMessage)+'</p></aside></main>';
       $('close-book').onclick=()=>d.close();
     }
     if(!target)return unavailable('请先打开可识别的单人聊天');
     let store;
     try{store=openStore()}catch{return unavailable('本机存储不可用或资料损坏，未改写记录')}
     const {raw,db}=store,b=db.branches.find(x=>x.target===target);
     const active=b?await replay(b,c):[];
     let src;
     try{src=await anchor(c)}catch{if(valid())unavailable('请先选择有效的聊天回复');return}
     if(run!==serial||!valid())return;
     const api=window.LCPlus;
     state=api.state();caps=api.capabilities();
     world=caps.cardHere&&state.status==='ready'?state.scope.worldId:'';
     const settings=api.effectiveSettings(),r=caps.lastGuide;
     const labels={invalid_section_policy:'人物分段范围或预算无效',target_mismatch:'本轮取材目标与外发用途不符',invalid:'请求参数无效',unavailable:'当前不可用',unsupported_generation:'本次生成不适用',preview_stale:'预览已失效',invalid_audience:'知情范围无效或未覆盖焦点人物',copy_risk:'建议重复素材',scripted_dialogue:'建议含预写对白',invalid_context:'公开摘要为空或超过 300 字',context_permit_required:'公开摘要未启用或请求归属',full_scene_removed:'已停用原幕联合指导',prompt_ambiguous:'并发中无法确认请求归属',prompt_stale:'请求已失效',no_match:'没有相关资料',permit_required:'未启用',invalid_format:'回复格式不符合要求',too_long:'回复过长',overlap:'事实已提供',budget:'超出预算',no_change:'模型判断无变化',quiet:'静默请求，已跳过',cancelled:'已取消',timeout:'已超时',stale:'来源已变更',failed:'模型调用失败',rate_limited:'请求限流',remote_disabled:'已禁止外发',disabled:'模块未启用',already_prepared:'已准备本轮指导'};
     const guideStatus=r?[{remote:'远程指导',local:'本地取材',local_fallback:'退回本地'}[r.mode],labels[r.reason]||(r.reason==='matched'?'已准备':r.reason),r.factsSkipped?'预算或数量限制，跳过 '+r.factsSkipped+' 条约定':''].filter(Boolean).join(' · ')||'已完成准备':'本聊天暂无取材记录';
     d.innerHTML=shell({html,index:page,src,c,world,b,caps,settings});
     d.dataset.page=String(page);
     const content=$('content');
     const refreshSignals=()=>{
       const grant=$('signal-grant'),card=$('signal-card');
       if(!grant||!card||!d.open)return;
       const live=api.capabilities(),effective=api.effectiveSettings(),remote=effective.remote;
       if($('grant-summary'))$('grant-summary').textContent=live.modelStatus?.state==='ready'?live.grantMessage+' · 提炼 '+live.extractGrantMessage:live.modelStatus?.label;
       if($('signal-emergency'))$('signal-emergency').hidden=!effective.emergency;
       grant.textContent=!remote?'已禁止':live.modelStatus?.state!=='ready'?live.modelStatus?.label:live.extractGrantId?(live.grantId?'指导与提炼':'仅提炼'):live.grantId?'已启用':'未启用';
       grant.classList.toggle('live',!!(remote&&(live.grantId||live.extractGrantId)));
       card.textContent=live.cardHere?'已同步':'未同步';
       card.classList.toggle('live',live.cardHere);
     };
     // Keep the rail current on configuration changes even outside the grant page.
     // Drop the old public view immediately if its card binding was invalidated.
     plugins.forEach(p=>p.watch?.(()=>{
       if(!d.open||run!==serial)return;
       refreshSignals();
       if((page===7||page===-1)&&world&&!api.capabilities().cardHere){
         content.innerHTML='<p>角色卡绑定已变化，请在同步后刷新。</p><button id="reload-view">刷新本页</button>';
         click('reload-view',()=>render());
       }
     }));
     const wire=container=>container.querySelectorAll('[data-page]').forEach(btn=>{
       btn.onclick=guarded(sameChat,()=>go(Number(btn.dataset.page)));
     });
     wire(d);
     if(openStudio)click('open-studio',openStudio);
     $('chat-name').onclick=()=>{
       const button=$('chat-name');
       button.setAttribute('aria-expanded',String(button.getAttribute('aria-expanded')!=='true'));
     };
     $('close-book').onclick=()=>d.close();
     const toggle=$('theme-book');
     toggle.setAttribute('aria-pressed',String(d.classList.contains('dark')));
     toggle.onclick=()=>{
       const dark=d.classList.toggle('dark');
       toggle.setAttribute('aria-pressed',String(dark));
       theme=dark?'dark':'light';
       try{localStorage.setItem(themeKey,theme)}
       catch{feedback('无法保存明暗偏好，本页内仍可切换。')}
     };
     feedback(message);
     const save=async(next,msg='已保存')=>{
       if(next)db.branches=db.branches.filter(x=>x.target!==target).concat(next);
       await saveStore(raw,db,valid);await render(msg);
     };
     if(page===-1){
       const items=world&&settings.recall?api.recall(state.scope,{viewerId:'player',purpose:'review',asOf:Number.MAX_SAFE_INTEGER,publicOnly:true,budget:6000}).items:[];
       content.innerHTML=overview({html,b,world,active,settings,caps,items,guideStatus});
       click('jump-grant',()=>go(6));click('jump-manual',()=>go(0));click('jump-history',()=>go(7));
       return;
     }
     if(page!==0){
       const plugin=plugins[page-1];
       if((!b&&!plugin.standalone)||(page===7&&(!world||!settings.recall))){
         content.innerHTML=onboarding(page,world,settings);wire(content);return;
       }
       await plugin.render({manualModel,refreshSignals,raw,db,b,c,active,src,content,$,click,guard,save,render,feedback,valid});
       return;
     }
     content.innerHTML=manual({html,b,world})+'<div id="manual-editor"></div>';
     if(!b){
       $('world').value=draftWorld??(world.length<=80?world:'');
       $('world').oninput=()=>{draftWorld=$('world').value;$('bind-error').textContent=''};
       click('bind',async()=>{
         const value=$('world').value.trim();
         if(!value){$('bind-error').textContent='请填写手工档案的世界 ID';return}
         try{await save(branch(c,value))}
         catch(e){if($('bind-error'))$('bind-error').textContent=e instanceof TypeError||e instanceof DOMException?'本机存储不可用，请检查浏览器权限和空间':e.message}
       });
     }
     $('restore').onchange=guard(async()=>{
        const f=$('restore').files[0];if(!f)return;
        check(f.size<=5000000,'文件过大');
        const loaded=unpack(await f.text(),c);
        check(!b||b.id===loaded.id&&b.world===loaded.world,'备份来自其他绑定');
        if(confirm('恢复本聊天的经历与记忆（含作者记录）。历史摘要不能验证人工记录的真实性。已确认备份可信并覆盖本地同一分支记录？'))await save(loaded);
     });
     if(!b)return;
     click('export-journal',()=>download('LCP-events.json',{format:'lcplus.journal.05',branch:b}));
     click('fork',async()=>{
       check(src.floor===c.chat.length-1,'请在最新回复处分支');
       const st=await import('/scripts/bookmarks.js');
       check(valid()&&openStore().raw===raw,'来源已变');
       const parent={chat:structuredClone(c.chat),chatId:c.chatId,characterId:c.characterId,
         characters:{[c.characterId]:{avatar:c.characters[c.characterId].avatar}},chatMetadata:{integrity:c.chatMetadata.integrity}};
       const name=await st.createBranch(src.floor,{swipeId:src.slot});
       check(name&&valid(),'未能确认分支来源');
       d.dataset.forking='true';
       d.innerHTML='<div id="feedback" role="status">正在核验分支并复制有效经历…</div><button id="close-book">关闭</button>';
       $('close-book').onclick=()=>d.close();
       await get().openCharacterChat(name);
       const child=get();check(child.chatId===name,'未能切换聊天');
       const next=await fork(b,parent,child);
       await saveStore(raw,{...db,branches:[...db.branches,next]},()=>identity(get())===next.target);
       d.close();
     });
     $('manual-editor').innerHTML=`<h2>记录本轮经历</h2>
       <label>已确认的事实或明确约定<input id="experience" maxlength="300" placeholder="简短记录，不推断人物动机"></label>
       <label>依赖经历<select id="parent"><option value="">无依赖</option>${active.map((e,i)=>`<option value="${i}">#${e.source.floor}　${html(e.text)}</option>`).join('')}</select></label>
       <button class="primary" id="record">记录</button>
       <h2>有效经历 · ${active.length}</h2><small>另有 ${b.events.length-active.length} 条已撤销或来源失效。撤销会同步停用依赖它的记录。</small>
       <div id="events">${active.map((e,i)=>`<div class="item"><div class="row"><small class="grow">#${e.source.floor} · 候选 ${e.source.slot+1} · ${html(e.kind)}</small><button class="revoke" id="revoke${i}">撤销</button></div>${html(e.text)}</div>`).join('')}</div>`;
     click('record',async()=>{const parent=active[$('parent').value];await save(await record(b,c,$('experience').value,parent?[parent.id]:[]))});
     active.forEach((e,i)=>click('revoke'+i,async()=>{
       const related=new Set([e.id]);
       const rows=b.notes?.length?await replay({...b,events:[...b.events,...b.notes]},c):active;
       check(valid()&&run===serial,'来源已变化，请重新打开');
       for(const row of rows)if(row.parents.some(id=>related.has(id)))related.add(row.id);
       if(related.size>1&&!confirm('撤销第 '+e.source.floor+' 楼的「'+e.text.slice(0,50)+(e.text.length>50?'…':'')+'」？将同时停用 '+(related.size-1)+' 条依赖记录。'))return;
       await save({...b,events:b.events.map(row=>row===e?{...row,revoked:true}:row)});
     }));
   };
   d.innerHTML='<div id="feedback">正在核对聊天…</div><button>关闭</button>';d.querySelector('button').onclick=()=>d.close();
   document.body.append(d);d.onclose=()=>{plugins.forEach(p=>p.leave?.());d.remove()};d.showModal();guarded(sameChat,()=>render())();
 };
 launcher.onclick=()=>open();
 const dispose=()=>{launcher.remove();link.remove();document.querySelector('#lcp-book')?.close()};
 dispose.showGrant=()=>{
   if(get().isGenerating())return {status:'busy'};
   open(6);
   return {status:'opening'};
 };
 return dispose;
}
