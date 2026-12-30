import {check,clean} from './journal.mjs';
import {modelEndpoint} from './model-profiles.mjs';

export const modelSettingsKey='lcplus.connection.v2';
export function endpoint(address){
 const url=modelEndpoint(address);
 const path=url.pathname.replace(/\/+$/,'');
 url.pathname=path.endsWith('/chat/completions')?path:(path||'/v1')+'/chat/completions';
 return url.href;
}

export const purposes=Object.freeze({
 default:'默认链',selection:'语义选材',guidance:'人物指导',extract:'事实提炼',summary:'纪要',action:'行动建议',
 scene:'原幕演绎',polish:'手工指导润色',cast:'多人同场',growth:'成长提案'
});
export const quickPlan=()=>({enabled:false,chains:{default:[{id:'quick',enabled:true,retries:0}]}});
export function routeRows(plan,purpose){
 return plan?.enabled?(plan.chains[purpose]??plan.chains.default):quickPlan().chains.default;
}
function normalizeConnection(v){
 const url=endpoint(v.url),model=clean(v.model,120),key=v.key?.trim()||'';
 check(!/[\r\n]/.test(key),'密钥格式错误');
 return {url,model,key,needsKey:!!key||!!v.needsKey,remember:v.remember===true};
}
export function normalizeLibrary(rows,previous=[]){
 check(Array.isArray(rows)&&rows.length<=32,'最多保存 32 个命名连接');
 const ids=new Set(['quick']),names=new Set(['快捷连接']);
 return rows.map(v=>{
   const id=clean(v.id,80),name=clean(v.name,48),item=normalizeConnection(v);
   check(!ids.has(id)&&!names.has(name),'连接名称或标识重复');
   const old=previous.find(r=>r.id===id);
   check(!old||old.url===item.url&&old.model===item.model,'更换接口或模型请新建连接');
   ids.add(id);names.add(name);
   return {id,name,...item};
 });
}
function normalizePlan(plan,library){
 check(plan&&typeof plan.enabled==='boolean'&&plan.chains?.default,'缺少默认链');
 const chains={};
 for(const [purpose,list] of Object.entries(plan.chains)){
   check(Object.hasOwn(purposes,purpose)&&Array.isArray(list)&&list.length&&list.some(r=>r.enabled===true),'每条链至少启用一个连接');
   const used=new Set();
   chains[purpose]=list.map(({id,enabled,retries})=>{
     check(!used.has(id)&&(id==='quick'||library.some(v=>v.id===id)),'连接重复或已删除');
     check(typeof enabled==='boolean'&&Number.isInteger(retries)&&retries>=0&&retries<=3,'额外重试次数必须是 0～3');
     used.add(id);
     return {id,enabled,retries};
   });
 }
 return {enabled:plan.enabled,chains,...(plan.enabled&&plan.automatic===true?{automatic:true}:{})};
}
export function modelSettings(storage){
 if(storage===undefined&&typeof window!=='undefined'){
   try{storage=window.localStorage}catch{}
 }
 let saved,raw;
 const options=room=>saved?.rooms.find(r=>r.room===room);
 function reload(){
   saved=null;
   try{
     raw=storage?.getItem(modelSettingsKey);
     const row=JSON.parse(raw);
     if(!row||!Array.isArray(row.rooms))return;
     const load=c=>({...c,key:c.remember===true&&typeof c.key==='string'?c.key:''});
     const library=normalizeLibrary((row.library??[]).map(load));
     const rooms=row.rooms.map(r=>({...r,plan:normalizePlan(r.plan??quickPlan(),library)}));
     saved={...normalizeConnection(load(row)),library,rooms};
   }catch{}
 }
 reload();
 function commit(next){
   if(!storage&&typeof window!=='undefined')throw Error('浏览器存储不可用');
   const persist=c=>({...c,key:c.remember?c.key:undefined});
   const data=JSON.stringify({...persist(next),library:next.library.map(persist)});
   check(!storage||storage.getItem(modelSettingsKey)===raw,'其他页面已修改配置，请刷新后再操作');
   storage?.setItem(modelSettingsKey,data);
   raw=data;saved=next;
 }
 function save(v,room){
   const quick=normalizeConnection(v);
   const library=normalizeLibrary(v.library??saved?.library??[],saved?.library);
   const old=options(room),plan=normalizePlan(v.plan??old?.plan??quickPlan(),library);
   const changed=quick.url!==saved?.url||quick.model!==saved?.model;
   if(old?.plan?.enabled&&!plan.enabled)check(v.consent===true,'请先确认恢复快捷连接的发送范围');
   if(plan.enabled){
     check(room,'请先打开当前聊天');
     check(v.consent===true||(!changed&&old?.plan?.enabled&&JSON.stringify(old.plan)===JSON.stringify(plan)),
       '请先确认模型链的发送范围');
   }
   const rooms=quick.url===saved?.url?saved.rooms.filter(r=>r.room!==room):[];
   for(const other of rooms){
     check(Object.values(other.plan.chains).flat().every(r=>r.id==='quick'||library.some(v=>v.id===r.id)),
       '其他分支仍在使用此连接，请先从对应模型链移除');
   }
   const selectionRetries=v.selectionRetries??0;
   check(Number.isInteger(selectionRetries)&&selectionRetries>=0&&selectionRetries<=3,'选材额外重试须为 0～3 次');
   if(room)rooms.push({room,plan,selection:v.selection===true,selectionRetries,guidance:!!v.guidance,extract:!!v.extract,batch:!!v.extract&&!!v.batch,
     context:!!v.guidance&&!!v.context,extractContext:!!v.extract&&!!v.extractContext,
     purpose:['summary','action'].includes(v.purpose)?v.purpose:'guidance'});
   commit({...quick,library,rooms});
 }
 function disable(room,fields){
   const row=options(room);
   if(row)commit({...saved,rooms:saved.rooms.map(r=>r===row?{...r,...fields}:r)});
 }
 function selected(room,purpose='default'){
   if(!saved)return null;
   const id=routeRows(options(room)?.plan,purpose).find(r=>r.enabled)?.id;
   return id==='quick'?saved:saved.library.find(r=>r.id===id);
 }
 function connection(room,purpose){
   const c=selected(room,purpose);
   check(c,'请先在设置中保存模型');
   check(!c.needsKey||c.key,'请补填'+(c.name||'快捷连接')+'的密钥');
   return {url:c.url,model:c.model,key:c.key};
 }
 function routes(room,purpose){
   const plan=options(room)?.plan;
   const rows=routeRows(plan,purpose).filter(r=>r.enabled);
   const automatic=plan?.enabled&&plan.automatic;
   const result=[];
   for(const row of automatic?rows:rows.slice(0,1)){
     const c=row.id==='quick'?saved:saved.library.find(v=>v.id===row.id);
     if(c.needsKey&&!c.key)continue;
     // Aliases of the same endpoint and model must not multiply a retry budget.
     if(result.some(v=>v.url===c.url&&v.model===c.model))continue;
     result.push({id:row.id,url:c.url,key:c.key,model:c.model,retries:automatic?row.retries:0});
   }
   return result;
 }
 return {reload,save,disable,selected,connection,routes,read:()=>saved,options,
   forget(){storage?.removeItem(modelSettingsKey);saved=null;raw=storage?.getItem(modelSettingsKey)}};
}

export async function probe({url,model,key},list,signal){
 const address=endpoint(url);
 const headers=key?{Authorization:'Bearer '+key}:{};
 const request={redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',headers,signal};
 if(!list){
   headers['Content-Type']='application/json';
   request.method='POST';
   request.body=JSON.stringify({model:clean(model,120),stream:false,max_tokens:32,messages:[{role:'user',content:'Reply with OK.'}]});
 }
 const response=await fetch(list?address.slice(0,-'chat/completions'.length)+'models':address,request);
 check(response.ok,'HTTP '+response.status);
 const body=await response.json();
 if(!list){
   const text=body?.choices?.[0]?.message?.content;
   check(typeof text==='string'&&text.trim(),'模型未返回有效文本');
   return;
 }
 const rows=Array.isArray(body)?body:body?.data;
 check(Array.isArray(rows),'未识别模型列表，可手动填写');
 const models=new Set();
 for(const row of rows){
   try{models.add(clean(typeof row==='string'?row:row.id,120))}catch{}
 }
 check(models.size,'没有可选模型，可手动填写');
 return [...models].sort();
}
