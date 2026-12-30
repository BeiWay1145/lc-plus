const preference='lcplus.calls.notifications.v1';
const modes=['failures','normal','verbose'];
const purposes={selection:'语义选材',guidance:'指导',extract:'提炼',summary:'纪要',action:'行动建议',review:'复核',other:'辅助任务'};
const labels={
 provider_rejected:'服务拒绝了请求，请检查连接和账户权限',
 safety_refusal:'服务拒绝生成，已停止处理',
 invalid_request:'请求参数或接口有误',invalid_output:'返回内容不完整或格式不符合要求',
 rate_limited:'请求受限，请等待冷却',service_error:'服务暂时不可用',
 timeout:'等待超时，请先核对请求状态',transport:'请求未能启动，请检查连接',
 unknown_delivery:'送达情况不明，请核对后再决定是否重试',unknown:'调用失败，请检查连接'
};
const endings={conflict:'其他页面正在处理本次请求',success:'已完成',finished:'已结束',no_change:'无变化',cancelled:'已取消',stale:'已失效'};
const stages={retrying:'等待重试',switching:'正在切换备用连接',queued:'排队中',reserved:'已预约',sent:'正在等待响应',pending:'已收到响应，等待来源核验',settled:'调用完成'};
function describe(event){
 if(event.purpose==='selection'&&event.fallbackUsed)
   return '语义选材 · '+(labels[event.errorClass]||'调用失败')+' · 尝试 '+event.attempt+' 次，已回退本地选材';
 return (purposes[event.purpose]||'辅助任务')+' · '+(event.fallbackUsed?'已返回本地资料':
   event.stage==='retrying'||event.stage==='switching'?stages[event.stage]:
   event.backupUsed&&!event.errorClass&&!['cancelled','stale'].includes(event.outcome)?'备用连接 · '+(endings[event.outcome]||stages[event.stage]):
   labels[event.errorClass]||endings[event.outcome]||stages[event.stage]);
}
function details(event){
 return [event.maxAttempts>1&&('尝试 '+event.attempt+'/'+event.maxAttempts),event.backupUsed&&'已切换备用',event.started?'已启动请求':event.sent?'已进入发送阶段':'尚未发送',event.elapsedMs+' ms',
   event.httpStatus&&'HTTP '+event.httpStatus,event.upstreamStatus&&'上游 '+event.upstreamStatus,
   event.providerCode,event.upstreamCode,event.errorClass,
   event.retryAt&&'冷却至 '+new Date(event.retryAt).toLocaleTimeString()].filter(Boolean).join(' · ');
}
export function callNotices(api){
 let mode='normal',stop,node,timer,active,epoch=0;
 const failures=new Map();
 try{
   const saved=localStorage.getItem(preference);
   if(modes.includes(saved))mode=saved;
 }catch{}
 function hide(){
   clearTimeout(timer);node?.remove();node=null;active=null;
 }
 function reset(){
   epoch++;failures.clear();hide();
 }
 function show(event,persistent){
   clearTimeout(timer);
   if(!node){
     node=document.createElement('section');
     node.id='lcp-call-notice';
     node.setAttribute('role','status');
     node.setAttribute('aria-live','polite');
     node.innerHTML='<div><strong></strong><span></span></div><details><summary>详情</summary><p></p></details><button type="button">知道了</button>';
     node.querySelector('button').onclick=()=>{
       if(!api.acknowledgeCall(active)){failures.delete(active);hide();if(failures.size)show(failures.values().next().value,true)}
     };
     if(node.showPopover)node.popover='manual';
     document.body.append(node);
     if(node.showPopover)node.showPopover();
   }
   if(active!==event.ticketId)node.querySelector('details').open=false;
   active=event.ticketId;
   node.dataset.severity=persistent?'error':'info';
   node.querySelector('strong').textContent=describe(event);
   node.querySelector('span').textContent=persistent&&event.purpose==='extract'?'本次未交付提炼结果，请在角色卡中核对。':'';
   node.querySelector('p').textContent=details(event)+(failures.size>1?' · 待处理 '+failures.size+' 条':'');
   node.querySelector('button').hidden=event.stage!=='settled';
   if(!persistent&&event.stage==='settled')timer=setTimeout(hide,2500);
 }
 function update(event){
   if(!event.managed)return;
   const id=event.ticketId;
   const ended=event.stage==='settled';
   const silent=event.handled||['cancelled','stale','conflict'].includes(event.outcome);
   const failure=ended&&event.errorClass&&(!event.fallbackUsed||event.purpose==='selection')&&!silent;
   if(failure){
     failures.set(id,event);
     while(failures.size>256)failures.delete(failures.keys().next().value);
   }else failures.delete(id);
   if(failures.size)return show(failures.values().next().value,true);
   if(event.purpose==='selection'&&mode!=='verbose'){if(active===id)hide();return}
   const degraded=event.fallbackUsed||event.backupUsed||event.stage==='switching'||event.stage==='retrying'||event.attempt>1;
   if(silent||mode!=='verbose'&&(!degraded||mode==='failures')){
     if(active===id)hide();
     return;
   }
   show(event,false);
 }
 function start(){
   if(stop)return;
   stop=api.subscribeCalls(event=>{
     const stamp=epoch;
     // Let the caller finish local validation and acknowledge an already handled failure.
     if(event.stage==='settled')setTimeout(()=>{
       if(stamp!==epoch)return;
       const latest=api.callStatus(event.ticketId);
       if(latest)update(latest);
     },0);
     else update(event);
   });
 }
 function recent(list){
   const rows=api.callReceipts().filter(r=>r.managed).slice(-8).reverse();
   list.replaceChildren(...rows.map(row=>{
     const item=list.ownerDocument.createElement('li'),event=api.callStatus(row.id);
     item.textContent=describe(event)+' · '+details(event)+(event.handled?' · 已确认':'');
     return item;
   }));
   if(!rows.length)list.textContent='本页还没有托管调用。';
 }
 return {start,reset,recent,dispose(){stop?.();stop=null;reset()},mount(select){
   select.value=mode;
   select.onchange=()=>{
     if(!modes.includes(select.value))return;
     mode=select.value;
     if(!failures.size)hide();
     try{localStorage.setItem(preference,mode)}catch{}
   };
 }};
}
