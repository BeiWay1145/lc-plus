import {check,clean} from './journal.mjs';
import {modelEndpoint} from './model-profiles.mjs';

export const modelSettingsKey='lcplus.connection.v2';
export function endpoint(address){
 const url=modelEndpoint(address);
 const path=url.pathname.replace(/\/+$/,'');
 url.pathname=path.endsWith('/chat/completions')?path:(path||'/v1')+'/chat/completions';
 return url.href;
}

export function modelSettings(storage){
 if(storage===undefined&&typeof window!=='undefined'){
   try{storage=window.localStorage}catch{}
 }
 let saved;
 function reload(){
   saved=null;
   try{
     const row=JSON.parse(storage?.getItem(modelSettingsKey));
     if(row&&row.url===endpoint(row.url)&&clean(row.model,120)===row.model&&Array.isArray(row.rooms))
       saved={...row,key:row.remember&&typeof row.key==='string'?row.key:''};
   }catch{}
 }
 reload();
 function commit(next){
   if(!storage&&typeof window!=='undefined')throw Error('浏览器存储不可用');
   storage?.setItem(modelSettingsKey,JSON.stringify({...next,key:next.remember?next.key:undefined}));
   saved=next;
 }
 function save(v,room){
   const url=endpoint(v.url),model=clean(v.model,120),key=v.key?.trim()||'';
   check(!/[\r\n]/.test(key),'密钥格式错误');
   const rooms=url===saved?.url?saved.rooms.filter(r=>r.room!==room):[];
   if(room)rooms.push({room,guidance:!!v.guidance,extract:!!v.extract,batch:!!v.extract&&!!v.batch,
     context:!!v.guidance&&!!v.context,extractContext:!!v.extract&&!!v.extractContext,
     purpose:['summary','action'].includes(v.purpose)?v.purpose:'guidance'});
   commit({url,model,key,needsKey:!!key,remember:!!v.remember,rooms});
 }
 function disable(room,fields){
   const row=saved?.rooms.find(r=>r.room===room);
   if(row)commit({...saved,rooms:saved.rooms.map(r=>r===row?{...r,...fields}:r)});
 }
 function connection(){
   check(saved,'请先在设置中保存模型');
   check(!saved.needsKey||saved.key,'请重新填写未记住的密钥');
   return {url:saved.url,model:saved.model,key:saved.key};
 }
 return {reload,save,disable,connection,read:()=>saved,options:room=>saved?.rooms.find(r=>r.room===room),
   forget(){storage?.removeItem(modelSettingsKey);saved=null}};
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
