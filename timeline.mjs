const names={
 start:'正文生成开始',swipe:'重掷开始',regen:'重新生成开始',end:'收到生成结束事件',
 received:'收到助手消息',switch:'候选切换',stop:'收到停止信号',busy:'观察到独立解析忙碌',
 idle:'独立解析退出忙碌',calc:'变量计算开始',computed:'变量计算结束',before:'MVU 写前事件',
 slot:'观察到槽位变化',late:'停止后观察到写回',sealed:'LCP 核验通过',missing:'复读时仍缺槽',
 edit:'正文或历史变更',check:'手动重新核验',open:'开始观察当前聊天'
};
export function watchTimeline({context,eligible,notify}){
 const items=[],listeners=[];
 let target=null,stop=null,busy=false,attempt=0,interval,until=0,seen,reported='',lastEnd=false;
 const c=context(),ev=c.eventTypes;
 const on=(name,fn)=>{if(name){listeners.push([name,fn]);c.eventSource.on(name,fn)}};
 function anchor(){
   const live=context(),t=eligible(live);
   if(t!==target){
     target=t;items.length=0;stop=null;seen=null;busy=false;reported='';attempt=0;lastEnd=false;
   }
   if(!t)return null;
   const floor=live.chat.length-1,m=live.chat[floor];
   if(!m||m.is_user||m.is_system)return {floor:null,index:null};
   const index=Number.isInteger(m.swipe_id)&&m.swipe_id>=0?m.swipe_id:null;
   const raw=index===null?null:m.variables?.[index]?.stat_data;
   return {floor,index,slot:raw==null?null:JSON.stringify(raw),key:JSON.stringify([floor,index,m.send_date])};
 }
 function log(kind,a=anchor()){
    if(!a||!target)return;
    const now=Date.now();
    items.push({kind,name:names[kind],at:now,attempt,floor:a.floor,index:a.index});
    if(items.length>80)items.shift();
    notify();
 }
 function poll(){
    const a=anchor();
    if(!a)return;
    const active=!!window.Mvu?.isDuringExtraAnalysis?.();
    if(active!==busy){busy=active;log(active?'busy':'idle',a)}
    if(a.index===null)return;
    if(stop&&a.key===stop.key&&a.slot!==null&&a.slot!==stop.slot&&!stop.late){
       stop.late=true;log('late',a);
    }else if(a.slot!==null&&seen?.key===a.key&&a.slot!==seen.slot)log('slot',a);
    seen=a;
 }
 function wake(){
   until=Date.now()+12000;
   if(!interval)interval=setInterval(()=>{
     poll();
     if(Date.now()>until){clearInterval(interval);interval=null}
   },100);
 }
 on(ev.CHAT_CHANGED,()=>{target=null;log('open');wake()});
 on(ev.GENERATION_STARTED,(type,opt,dry)=>{
    if(dry||!['normal','swipe','regenerate'].includes(type)||!anchor())return;
    attempt++;lastEnd=false;stop=null;reported='';seen=null;
    log(type==='normal'?'start':type==='swipe'?'swipe':'regen',{floor:null,index:null});wake();
 });
 on(ev.GENERATION_ENDED,()=>{if(!lastEnd){lastEnd=true;log('end')}wake()});
 on(ev.GENERATION_STOPPED,()=>{stop=anchor();log('stop',stop);wake()});
 on(ev.MESSAGE_SWIPED,()=>{seen=null;reported='';log('switch');wake()});
 for(const e of ['MESSAGE_DELETED','MESSAGE_EDITED','MESSAGE_SWIPE_DELETED'])on(ev[e],()=>{seen=null;reported='';log('edit');wake()});
 on(ev.MESSAGE_RECEIVED,()=>{log('received');poll();wake()});
 on('mag_variable_update_started',()=>{log('calc');wake()});
 on('mag_variable_update_ended',()=>{log('computed');wake()});
 on('mag_before_message_update',x=>{
   const a=anchor();
   if(!a||a.floor!==x?.message_id)return;
   seen=a;
   log('before',{floor:x.message_id,index:x.swipe_id});wake();
 });
 log('open');
 return {
   entries(){anchor();return items.slice().reverse()},
   late(){const a=anchor();return !!stop?.late&&a?.key===stop.key},
   sealed(){poll();log('sealed')},
   checked(status,manual){
     poll();
     if(manual)log('check');
     if(status==='missing'&&reported!=='missing')log('missing');
     reported=status;
   },
   remove(){clearInterval(interval);for(const [name,fn]of listeners)c.eventSource.removeListener(name,fn);items.length=0}
 };
}
