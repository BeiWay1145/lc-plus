import {storageKey,identity,nextBinding,project,resolvePublished} from './publication.mjs';

function load(){
 const raw=localStorage.getItem(storageKey);
 if(raw===null)return [];
 const rows=JSON.parse(raw);
 if(!Array.isArray(rows)||new Set(rows.map(r=>r.target)).size!==rows.length)throw Error('发布记录损坏，请先保留副本');
 return rows;
}
export function current(c,generation){
 const row=load().find(r=>r.target===identity(c));
 return resolvePublished(row,c,generation);
}
export function mount({dialog,frame,get,invalidate,report}){
 const target=identity(get());
 const status=document.createElement('span');
 status.style.cssText='margin:0 12px;color:#514336;font-size:13px';
 const manage=document.createElement('button');
 manage.id='lcp-manage';
 manage.style.cssText='color:#fff;background:#96372c;border:0;border-radius:5px;padding:6px 16px;cursor:pointer';
 manage.textContent='发布与绑定';
 dialog.insertBefore(status,frame); dialog.insertBefore(manage,frame);
 function refresh(){
   try{
    const row=load().find(r=>r.target===target);
    status.textContent=(!target?'未识别聊天':row?'已绑定 · '+row.history.at(-1).data.place.name+' · '+row.history.at(-1).id.slice(0,8):'当前聊天未绑定')
        +'　上轮取材 '+(report()||'—');
   }catch{status.textContent='无法读取发布记录'}
 }
 refresh();
 manage.onclick=()=>{
   const panel=document.createElement('dialog');
   panel.id='lcp-review';
   panel.style.cssText='width:min(92vw,570px);padding:24px;border:1px solid #bfb09d;border-radius:9px;background:#faf8f2;color:#312c24;font:14px/1.65 "Microsoft YaHei",sans-serif;overflow-wrap:anywhere;max-height:85vh';
   const line=(text,style='')=>{
     const node=document.createElement('div');node.style.cssText=style;node.textContent=text;panel.append(node);return node;
   };
   const button=(text,action,fn)=>{
     const b=document.createElement('button');b.textContent=text;b.id='release-'+action;
     b.style.cssText='background:'+(action==='publish'?'#96372c;color:white':'#f4f0e6;color:#702e26')+';border:1px solid #d5cabb;border-radius:5px;padding:7px 11px;margin:8px 6px 0 0;cursor:pointer';
     b.onclick=fn;panel.append(b);
   };
   line('发布当前场景','font:bold 22px SimSun,serif;margin-bottom:12px');
   const msg=line('','color:#9a342c');
   const context=get(), snapshot=localStorage.getItem(storageKey);
   try{
     if(!target||target!==identity(context))throw Error('聊天已切换或身份不明。请重新打开工作台。');
     const previous=load().find(r=>r.target===target);
     const active=previous?.history.at(-1);
     line('当前卡　'+context.characters[context.characterId].name);
     line('当前聊天　'+context.chatId,'font-size:12px;color:#655b50');
     line(active?'使用中　'+active.data.name+' / '+active.data.place.name+' · '+active.id.slice(0,8):'尚未绑定。首次发布将为这一个聊天分配独立身份。','color:#275e4c;margin:10px 0');
     const draft=()=>frame.contentWindow.lcpDraft?.();
     let data;
     try{
       const d=draft();
       const candidate=project(d);
       if(previous&&previous.worldId!==candidate.worldId)throw Error('世界不同，必须先解除当前绑定。');
       line('待发布　'+candidate.name+' / '+candidate.place.name,'font-weight:bold');
       line('世界 '+candidate.worldId+'　地点 '+candidate.place.id+'　排除其他归属 '+(d.place.facts.length-candidate.place.facts.length)+' 条','font-size:12px');
       for(const f of candidate.place.facts){
         line(f.text,'border-top:1px solid #ded7c9;padding-top:7px;margin-top:8px');
         line(f.id+' · #'+f.tag+' · '+f.source,'color:#655b50;font:12px/1.6 Consolas,monospace');
       }
       data=candidate;
     }catch(e){msg.textContent=e.message}
     line('只发布以上公开事实。地点由你手动指定，询问环境或输入 #标签 时取材。编辑草稿不会自动更新。仅保存在当前浏览器。','margin-top:12px;color:#695e53');
     const change=action=>async()=>{
       try{
         if(action==='unbind'&&!confirm('解除此聊天绑定并清除它的本地版本历史？草稿不变。'))return;
         const result=await navigator.locks.request(storageKey,()=>{
           if(get().isGenerating()||!panel.open||!dialog.open||identity(get())!==target||localStorage.getItem(storageKey)!==snapshot)
              throw Error('聊天或发布版本已变化，请重新核对。');
           if(action==='publish'&&JSON.stringify(project(draft()))!==JSON.stringify(data))
              throw Error('草稿已变化，请重新核对。');
           const next=nextBinding(previous,target,action,data);
           const rows=load().filter(r=>r.target!==target);
           if(next)rows.push(next);
           invalidate();
           localStorage.setItem(storageKey,JSON.stringify(rows));
           return next;
         });
         panel.close();refresh();
         if(!result)status.textContent='已解除绑定 · 草稿保留';
       }catch(e){msg.textContent=e.message;panel.scrollTop=0}
     };
     if(data)button(previous?'确认更新':'确认发布并绑定','publish',change('publish'));
     if(previous?.history.length>1)button('回退至 '+previous.history.at(-2).id.slice(0,8),'rollback',change('rollback'));
     if(previous)button('解除绑定','unbind',change('unbind'));
   }catch(e){msg.textContent=e.message}
   button('取消','cancel',()=>panel.close());
   document.body.append(panel);panel.onclose=()=>panel.remove();panel.showModal();
 };
}
