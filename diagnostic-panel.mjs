import {diagnose,states} from './diagnostics.mjs';
import {watchTimeline} from './timeline.mjs';

export function mountDiagnostics({sample,context,eligible}){
 const host=document.createElement('div');
 host.id='lcp-diagnostics';
 const root=host.attachShadow({mode:'open'});
 root.innerHTML=`<style>
 :host{font:14px/1.6 "Microsoft YaHei",sans-serif;color:#312c24}
 *{box-sizing:border-box}
 [hidden]{display:none!important}
 button{cursor:pointer;font:inherit;border:1px solid #c8bda9;background:#faf8f2;color:#85342e;padding:6px 13px;border-radius:5px}
 button:hover{background:#f2e6d9}button:focus-visible{outline:2px solid #96372c}
 #open,section{position:fixed;z-index:3000;right:14px;box-shadow:0 10px 34px #14100844}
 #open{top:72px;color:#fff;background:#275e4c;border:0}
 section{top:58px;width:min(375px,calc(100vw - 28px));max-height:calc(100dvh - 84px);overflow:auto;background:#faf8f2;border:1px solid #d3c9b9;border-radius:9px;padding:19px}
 header,footer,.pair,.line{display:flex;justify-content:space-between;align-items:center;gap:8px}
 header{font:bold 20px SimSun,serif}header button{font:13px sans-serif;border:0}
 small,.muted{color:#706553;font:12px/1.6 "Microsoft YaHei",sans-serif}
 .chat{overflow-wrap:anywhere;margin:6px 0 12px}
 .pair>div{width:50%;background:#f0ebdf;padding:9px 13px;border-radius:5px}
 .pair b{display:block;font:600 22px/1.35 Georgia,serif}
 #status{border-left:3px solid;margin:14px 0;padding:10px 13px;background:#f6ebe1;color:#943c2c}
 #status.good{background:#e7efe9;color:#205846;border-color:#275e4c}
 #why{font-size:13px;color:#51483d;margin-top:3px}
 .line{font-size:13px;padding:6px 0;border-bottom:1px solid #ded6c9}
 .line span:last-child{font-family:Consolas,"Microsoft YaHei",monospace;text-align:right;overflow-wrap:anywhere}
 #siblings{display:flex;gap:5px;flex-wrap:wrap;margin:7px 0}
 #siblings span{font-size:12px;padding:3px 7px;background:#ede8dc;border-radius:4px}
 #siblings .selected{background:#275e4c;color:white}
 footer{margin:14px 0 8px}#verify{color:white;background:#96372c;border:0}#verify:disabled{opacity:.65}
 #timeline{max-height:212px;overflow:auto;border-top:1px solid #d8d0bf;margin-top:6px}
 #timeline div{display:grid;grid-template-columns:88px 1fr auto;gap:4px;padding:4px 0;font:12px/1.6 "Microsoft YaHei",sans-serif;border-bottom:1px dashed #ded6c9}
 #timeline time,#timeline code{color:#726958;font:12px/1.6 Consolas,monospace}
 #timeline [data-kind=late],#timeline [data-kind=missing],#timeline [data-kind=stop]{color:#9a342c;font-weight:bold}
 #timeline [data-kind=sealed]{color:#275e4c;font-weight:bold}
 summary{cursor:pointer;font-weight:bold;color:#275e4c}
 #lines .line{padding:3px 0}
 </style>
 <button id="open">MVU 诊断</button>
 <section hidden aria-label="MVU 状态诊断">
 <header>MVU 状态诊断<button id="close">收起 ×</button></header>
 <div class="muted chat" id="chat"></div>
 <div class="pair"><div><small>助手楼层 · 从 0 起</small><b id="floor"></b></div><div><small>选中候选 · 从 1 起</small><b id="index"></b></div></div>
 <div id="status" role="status"><b id="title"></b><div id="why"></div></div>
 <details open><summary>解析时间线 · 最近在上</summary>
 <div id="timeline"></div><small>仅当前聊天 · 观察时间 · 不含正文</small></details>
 <div id="lines"></div>
 <div id="siblings"></div>
 <footer><small id="time"></small><button id="verify">重新核验</button></footer>
 <small>只读 · 不补写变量，不发起模型请求。候选标签仅显示槽位是否存在，切换请使用酒馆按钮。</small>
 </section>`;
 document.body.append(host);
 const el=id=>root.getElementById(id);
 const panel=root.querySelector('section');
 const clock=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
 const display=(id,value)=>el(id).textContent=value;
 let timeline;
 function draw(){
    if(!timeline||panel.hidden)return;
    const box=el('timeline');
    box.replaceChildren();
    for(const x of timeline.entries()){
       const row=document.createElement('div');
       row.dataset.kind=x.kind;
       const time=document.createElement('time'),name=document.createElement('span'),at=document.createElement('code');
       time.textContent=clock(x.at)+'.'+String(x.at%1000).padStart(3,'0');
       name.textContent=x.name;
       at.textContent=x.floor==null?'—':'#'+x.floor+' / '+(x.index==null?'?':x.index+1);
       row.append(time,name,at);box.append(row);
    }
    if(!box.childElementCount)box.textContent='暂无可显示的事件';
 }
 function paint(s){
    const {status}=s;
    panel.dataset.status=status;
    display('title',states[status][0]);display('why',states[status][1]);
    if(status==='stopped'&&timeline.late()){
       display('title','停止后观察到写回');
       display('why','同一候选槽在停止后发生变化。未采纳该结果，请先核对来源。');
    }
    el('status').className=status==='ready'?'good':'';
    display('chat',s.chat||'—');
    display('floor',s.floor>=0?'#'+s.floor:'—');
    display('index',s.index!=null?(s.index+1)+' / '+s.total:'—');
    el('lines').replaceChildren();
    for(const [label,value] of [['解析配置',s.mode],['消息尾楼',s.last>=0?'#'+s.last:'—'],['前驱助手楼',s.previous],
      ['变量来源',s.source],['当前槽',s.slot],['MVU 读口',s.api],['已选历史',s.proof],['本地核验记录',s.receipt],
      ['记录时间',s.verifiedAt?clock(s.verifiedAt):'—']]){
       const row=document.createElement('div');row.className='line';
       for(const str of [label,value||'—']){const item=document.createElement('span');item.textContent=str;row.append(item)}
       el('lines').append(row);
    }
    el('siblings').replaceChildren();
    for(const x of s.siblings||[]){
       const badge=document.createElement('span');
       if(x.index===s.index)badge.className='selected';
       badge.textContent='候选 '+(x.index+1)+(x.present?' · 有槽':' · 空槽');el('siblings').append(badge);
    }
    display('time','本次读取 '+clock(Date.now()));
 }
 let seq=0,timer,settle;
 async function refresh(manual=false){
    if(panel.hidden)return;
    const run=++seq;
    el('verify').disabled=true;
    let data;
    try{data=await diagnose(sample)}catch{data={status:'error'}}
    if(run!==seq||panel.hidden)return;
    timeline.checked(data.status,manual===true);
    paint(data);draw();
    panel.dataset.read=String(run);
    el('verify').disabled=false;
 }
 function schedule(){
    if(panel.hidden)return;
    seq++;
    paint({status:'changed'});
    clearTimeout(timer);clearTimeout(settle);
    timer=setTimeout(refresh,60);
    settle=setTimeout(refresh,500);
 }
 function toggle(open){
    panel.hidden=!open;el('open').hidden=open;
    if(open)refresh();else{seq++;clearTimeout(timer);clearTimeout(settle)}
 }
 el('verify').onclick=()=>refresh(true);
 el('open').onclick=()=>toggle(true);el('close').onclick=()=>toggle(false);
 const c=context(),ev=c.eventTypes;
 const events=['CHAT_CHANGED','CHAT_RENAMED','MESSAGE_RECEIVED','MESSAGE_EDITED','MESSAGE_UPDATED','MESSAGE_SENT',
   'MESSAGE_SWIPED','MESSAGE_DELETED','MESSAGE_SWIPE_DELETED','GENERATION_STARTED','GENERATION_STOPPED','GENERATION_ENDED',
   'CHARACTER_MESSAGE_RENDERED'].map(k=>ev[k]).filter(Boolean);
 events.push('mag_variable_update_started','mag_variable_update_ended','mag_before_message_update');
 for(const name of events)c.eventSource.on(name,schedule);
 window.addEventListener('storage',schedule);
 timeline=watchTimeline({context,eligible,notify:()=>{
    draw();
    if(!panel.hidden){clearTimeout(timer);timer=setTimeout(refresh,90)}
 }});
 return {refresh:schedule,sealed:()=>timeline.sealed(),remove(){
   timeline.remove();
   toggle(false);host.remove();
   for(const name of events)c.eventSource.removeListener(name,schedule);
   window.removeEventListener('storage',schedule);
 }};
}
