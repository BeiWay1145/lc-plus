import {check,clean} from './journal.mjs';
import {endpoint,normalizeLibrary,probe,purposes,quickPlan,routeRows} from './model-settings.mjs';

const materials={selection:'本轮输入、必要前文与公开短目录',guidance:'人物资料与获准摘要',extract:'输入、完整回复及获准前情',summary:'卡侧纪要材料',action:'行动材料',
 scene:'自动检索原幕全文',polish:'手工预览资料',cast:'各人物公开资料',growth:'选中回复节选'};
export const chainMarkup=`<details id="chain-editor"><summary>命名连接与备用模型链</summary>
 <p>连接库由本浏览器共用。顺序按当前分支保存。默认只用首个已启用连接。</p>
 <div id="connection-library"></div>
 <div class="dispatch-fields">
 <label>连接名称<input id="connection-name" maxlength="48" autocomplete="off"></label>
 <label>接口地址<input id="connection-url" type="url" placeholder="https://…/v1" autocomplete="off"></label>
 <label>模型<input id="connection-model" maxlength="120" autocomplete="off"></label>
 <label>独立密钥<input type="password" id="connection-key" autocomplete="off"></label></div>
 <label class="dispatch-check"><input id="connection-remember" type="checkbox">在本机明文记住此密钥，同源脚本可读</label>
 <div class="dispatch-actions"><button id="connection-add">添加到连接库</button><button id="connection-test">测试连接</button><button id="connection-list">获取模型列表</button><button id="connection-reset">清空表单</button></div>
 <select hidden aria-label="连接可用模型" id="connection-options"></select>
 <small id="chain-status" role="status">新增连接后请保存并应用。测试仅发送固定短句。</small>
 <label class="dispatch-check"><input id="chain-enabled" type="checkbox">当前分支使用模型链</label>
 <section id="chain-plan" hidden>
 <label class="dispatch-check"><input id="chain-automatic" type="checkbox">允许本分支的托管请求自动重试和切换备用连接</label>
 <small>选材、指导、纪要、行动建议、提炼和原幕演绎可将同一材料发给以下备用服务，最多合计 8 次，可能额外计费。手动工具始终只用首选。拒绝或送达不明时停止。</small>
 <label>编辑用途<select id="chain-purpose"></select></label>
 <label class="dispatch-check" id="chain-follow-label"><input id="chain-follow" type="checkbox">跟随默认链</label>
 <div id="chain-rows"></div>
 <div class="dispatch-actions"><select id="chain-pick" aria-label="选择连接"></select><button id="chain-add">加入链尾</button></div>
 <small>拖动排序或用上移、下移。每项可额外重试 0～3 次。限流时遵守网关冷却。</small>
 </section>
 </details>
 <section id="chain-review" hidden><strong>当前分支 · 发送范围</strong>
 <p>仅在启用或手动调用相应用途时发送。首项为首选，开启自动切换后备用服务也可能收到相同内容。</p>
 <div id="chain-preview"></div>
 <label class="dispatch-check"><input id="chain-consent" type="checkbox">我已核对各用途的内容和目标服务，同意本次路由变更</label>
 </section>`;

export function chainEditor({$,click,settings,changed,enabled,valid}){
 let library=[],plan,editing,control,drag,scope,original,dirty=false;
 const status=text=>{$('chain-status').textContent=text};
 const purpose=()=>$('chain-purpose').value;
 const node=(tag,text,cls)=>{
   const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el;
 };
 const button=(text,cls,fn)=>{
   const el=node('button',text,cls);el.type='button';
   el.onclick=()=>{if(valid())fn()};return el;
 };
 function stop(){control?.abort();control=null}
 function clear(){
   stop();editing=null;
   for(const k of ['name','url','model','key']){
     const el=$('connection-'+k);el.value='';el.disabled=false;
   }
   $('connection-key').placeholder='可留空';
   $('connection-remember').checked=false;
   $('connection-add').textContent='添加到连接库';
   $('connection-options').hidden=true;
   $('connection-list').disabled=false;
   dirty=false;
 }
 function edit(item){
   clear();editing=item;
   for(const k of ['name','url','model'])$('connection-'+k).value=item[k];
   $('connection-url').disabled=$('connection-model').disabled=$('connection-list').disabled=true;
   $('connection-key').placeholder=item.key?'已设置，留空沿用':item.needsKey?'需要补填':'可留空';
   $('connection-remember').checked=item.remember;
   $('connection-add').textContent='应用到连接库';
   status('可修改名称、补填或更换密钥。变更接口或模型请添加新连接。');
 }
 function entry(){
   const url=endpoint($('connection-url').value);
   check(!editing||url===editing.url,'接口已变化，请新建连接');
   const key=$('connection-key').value.trim()||editing?.key||'';
   check(!editing?.needsKey||key,'请补填此连接的密钥');
   return {url,key,model:$('connection-model').value.trim(),remember:$('connection-remember').checked};
 }
 const choices=()=>[{id:'quick',name:'快捷连接',url:$('remote-url').value,model:$('remote-model').value},...library];
 function describe(c){
   let address='地址未填写';
   try{address=endpoint(c.url)}catch{}
   return c.name+' · '+(c.model||'未选模型')+' · '+address+(c.needsKey&&!c.key?' · 待补密钥':'');
 }
 function preview(){
   $('chain-consent').checked=false;
   $('chain-review').hidden=!plan.enabled&&!original;
   const items=choices();
   $('chain-preview').replaceChildren(...Object.entries(materials).map(([key,label])=>{
     const auto=plan.enabled&&plan.automatic&&!['polish','cast','growth'].includes(key);
     const path=routeRows(plan,key).filter(r=>r.enabled).slice(0,auto?Infinity:1).map(r=>describe(items.find(c=>c.id===r.id)));
     const row=node('div','','chain-route');
     row.append(node('strong',purposes[key]+' · '+label),node('span',path.join(' → ')||'请启用连接'));
     return row;
   }));
 }
 function update(){
   changed();renderRows();
 }
 function renderLibrary(){
   const rows=library.map(item=>{
     const row=node('div','','dispatch-actions chain-connection');
     row.append(node('span',describe(item)),button('编辑','connection-edit',()=>edit(item)),
       button('删除','connection-delete',()=>{
         if(Object.values(plan.chains).some(list=>list.some(r=>r.id===item.id))){
           status('请先从各用途链中移除此连接。');return;
         }
         if(editing===item)clear();
         library=library.filter(c=>c!==item);
         renderLibrary();update();status('已从草稿移除，保存后生效。');
       }));
     return row;
   });
   $('connection-library').replaceChildren(...rows);
 }
 function renderRows(){
   const key=purpose(),follow=!plan.chains[key],list=routeRows({...plan,enabled:true},key);
   $('chain-plan').hidden=!plan.enabled;
   $('chain-follow-label').hidden=key==='default';
   $('chain-follow').checked=follow;
   const items=choices(),available=items.filter(c=>!list.some(r=>r.id===c.id));
   $('chain-pick').replaceChildren(...available.map(c=>new Option(c.name,c.id)));
   $('chain-add').disabled=$('chain-pick').disabled=follow||!available.length;
   function move(i,j){
     if(follow||j<0||j>=list.length||i===j)return;
     list.splice(j,0,list.splice(i,1)[0]);update();
   }
   $('chain-rows').replaceChildren(...list.map((r,i)=>{
     const row=node('div','','chain-row dispatch-actions'),label=node('label','','dispatch-check');
     const use=node('input','','chain-use');use.type='checkbox';use.checked=r.enabled;
     label.append(use,document.createTextNode((i+1)+' · '+items.find(c=>c.id===r.id).name));
     use.onchange=()=>{r.enabled=use.checked;update()};
     const retries=node('select','','chain-retries');
     retries.setAttribute('aria-label','额外重试');
     for(let n=0;n<=3;n++)retries.add(new Option('重试 '+n,n));
     retries.value=String(r.retries);retries.onchange=()=>{r.retries=+retries.value;update()};
     const up=button('上移','chain-up',()=>move(i,i-1)),down=button('下移','chain-down',()=>move(i,i+1));
     up.disabled=!i;down.disabled=i===list.length-1;
     row.append(label,retries,up,down,button('移除','chain-remove',()=>{list.splice(i,1);update()}));
     if(follow)for(const el of row.querySelectorAll('input,button,select'))el.disabled=true;
     row.draggable=!follow;
     row.ondragstart=e=>{drag=i;e.dataTransfer.setData('text/plain',String(i))};
     row.ondragover=e=>e.preventDefault();
     row.ondragend=()=>{drag=null};
     row.ondrop=e=>{e.preventDefault();if(valid()&&Number.isInteger(drag))move(drag,i);drag=null};
     return row;
   }));
 }
 $('chain-purpose').replaceChildren(...Object.entries(purposes).map(([k,v])=>new Option(v,k)));
 $('chain-purpose').onchange=renderRows;
 $('chain-follow').onchange=()=>{
   if(purpose()==='default')return;
   if($('chain-follow').checked)delete plan.chains[purpose()];
   else plan.chains[purpose()]=structuredClone(plan.chains.default);
   update();
 };
 $('chain-automatic').onchange=()=>{plan.automatic=$('chain-automatic').checked;update()};
 $('chain-enabled').onchange=()=>{plan.enabled=$('chain-enabled').checked;update()};
 click('chain-add',()=>{
   const id=$('chain-pick').value;
   if(id)plan.chains[purpose()].push({id,enabled:true,retries:0});
   update();
 });
 for(const field of ['url','name','key','model','remember']){
   $('connection-'+field).oninput=()=>{
     dirty=true;stop();$('chain-consent').checked=false;
     if(field==='url'||field==='key')$('connection-options').hidden=true;
     if(field==='url')$('connection-key').value='';
   };
 }
 click('connection-reset',()=>{clear();status('已清空表单')});
 click('connection-add',()=>{
   const item={...entry(),id:editing?.id??crypto.randomUUID(),name:clean($('connection-name').value,48)};
   library=normalizeLibrary(editing?library.map(c=>c===editing?item:c):[...library,item],library);
   clear();renderLibrary();update();status('已加入草稿，请保存并应用。');
 });
 async function test(list){
   check(enabled(),'模块设置已禁止外发');
   stop();
   const c=entry(),ctrl=control=new AbortController(),timer=setTimeout(()=>ctrl.abort(),20000);
   status('正在请求…');
   try{
     const models=await probe(c,list,ctrl.signal);
     if(ctrl!==control||!valid()||ctrl.signal.aborted)return;
     if(list){
       $('connection-options').replaceChildren(...models.map(m=>new Option(m,m)));
       $('connection-options').hidden=false;$('connection-model').value=models[0];dirty=true;
     }
     status(list?'已获取模型列表':'测试成功');
   }catch{if(ctrl===control)status(ctrl.signal.aborted?'请求超时':'请求失败，请核对连接')}
   finally{clearTimeout(timer)}
 }
 $('connection-options').onchange=()=>{$('connection-model').value=$('connection-options').value;dirty=true;stop()};
 click('connection-test',()=>test(false));click('connection-list',()=>test(true));
 function load(id,force=false){
   if(!force&&scope===id&&plan)return;
   clear();scope=id;
   library=structuredClone(settings.read()?.library??[]);
   plan=structuredClone(settings.options(id)?.plan??quickPlan());original=plan.enabled;
   $('chain-automatic').checked=!!plan.automatic;
   $('chain-purpose').value='default';$('chain-enabled').checked=plan.enabled;
   renderLibrary();renderRows();preview();
 }
 function values(){
   check(!dirty,'请先将连接表单加入连接库，或清空表单');
   return {library,plan,consent:$('chain-consent').checked};
 }
 return {load,values,preview,stop};
}
