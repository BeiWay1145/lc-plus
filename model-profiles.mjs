import {check,clean} from './journal.mjs';

const storageKey='lc-plus.model-profiles.v1';

export function modelEndpoint(value){
 const help='请输入 HTTPS 或本机接口的完整地址，地址不能含凭据、参数或片段';
 const address=value.trim();
 let url;
 try{url=new URL(address)}catch{throw Error(help)}
 check(!url.username&&!url.password&&!/[?#]/.test(address)&&
   (url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)),help);
 return url;
}

function profile({name,url,model}){
 return {name:clean(name,60),url:modelEndpoint(url).href,model:clean(model,120)};
}

export function openModelProfiles(storage){
 if(storage===undefined){
   try{storage=globalThis.localStorage}catch{}
 }
 let profiles=[],selected='';
 try{
   const data=JSON.parse(storage?.getItem(storageKey));
   if(Array.isArray(data?.profiles)){
     for(const entry of data.profiles){
       try{
         const item=profile(entry);
         if(!profiles.some(p=>p.name===item.name))profiles.push(item);
       }catch{}
     }
     if(profiles.some(item=>item.name===data.selected))selected=data.selected;
   }
 }catch{}
 function commit(next,name){
   check(storage,'当前浏览器无法保存本机配置');
   storage.setItem(storageKey,JSON.stringify({profiles:next,selected:name}));
   profiles=next;
   selected=name;
 }
 function find(name){
   const item=profiles.find(p=>p.name===name);
   check(item,'请先选一条配置');
   return {...item};
 }
 return {
   list:()=>profiles.map(p=>p.name),
   selected:()=>selected,
   current:()=>selected?find(selected):null,
   save(data){
     const item=profile(data);
     commit([...profiles.filter(p=>p.name!==item.name),item],item.name);
     return item;
   },
   load(name){
     const item=find(name);
     commit(profiles,item.name);
     return item;
   },
   remove(name){
     const item=find(name);
     commit(profiles.filter(p=>p.name!==item.name),selected===item.name?'':selected);
   },
 };
}
