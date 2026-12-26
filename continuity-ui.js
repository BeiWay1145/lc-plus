import {identity} from './publication.mjs';
import {beginTrack,commit,digest,forkTrack,locate,resolveTrack,trackKey} from './continuity.mjs';

const load=()=>JSON.parse(localStorage.getItem(trackKey)||'[]');
const read=c=>load().find(t=>t.target===identity(c));
export function tracking(c,generation,route){
    const t=read(c);
    return t?resolveTrack(t,c,generation,route.generationType):undefined;
}
export function mountTrack({dialog,frame,get,invalidate,version}){
 const launch=document.createElement('button');
 launch.textContent='场景连续性 · 模拟卡侧';
 launch.id='lcp-track';
 launch.style.cssText='background:#275e4c;color:white;padding:6px 10px;border:0;border-radius:5px;margin-left:8px;cursor:pointer';
 dialog.insertBefore(launch,frame);
 const refresh=()=>{
    const track=read(get());
    const manual=dialog.querySelector('#lcp-manage');
    manual.disabled=!!track;
    manual.style.opacity=track?'.45':'1';
    dialog.querySelector('span').hidden=!!track;
    if(track){
      const row=track.rows.find(r=>r.key===locate(get())?.key);
      launch.textContent='连续模式 · '+(row?track.places.find(p=>p.id===row.place)?.name:'待确认')+'（模拟）';
    }else launch.textContent='场景连续性 · 模拟卡侧';
 };
 refresh();
 launch.onclick=async()=>{
    const panel=document.createElement('dialog');
    panel.id='track-panel';
    panel.style.cssText='border:1px solid #baab90;color:#332e27;background:#faf8f2;border-radius:9px;width:min(570px,94vw);max-height:88vh;padding:24px;font:14px/1.7 Microsoft YaHei,sans-serif;overflow-wrap:anywhere';
    const node=(tag,text,style='')=>{
        const n=document.createElement(tag);n.textContent=text;n.style.cssText=style;panel.append(n);return n;
    };
    const field=(id,label,options,value)=>{
        node('div',label,'color:#665d51;margin-top:9px;font-size:13px');
        const input=node(options?'select':'input','','background:#fff;color:#332e27;width:100%;padding:6px;border:1px solid #cbbfa9;border-radius:4px');
        input.id='track-'+id;
        for(const [key,text] of options||[])input.add(new Option(text,key));
        if(value!==undefined)input.value=value;
        return input;
    };
    const button=(key,title,fn)=>{
        const b=node('button',title,'background:#275e4c;color:white;border-radius:4px;padding:7px 10px;border:0;margin:14px 8px 0 0;cursor:pointer');
        b.id='track-'+key;b.onclick=async()=>{
            b.disabled=true;
            try{await fn()}catch(e){error.textContent=e.message;panel.scrollTop=0}
            finally{b.disabled=false}
        };
    };
    node('div','场景连续性 · 模拟卡侧','font:bold 21px SimSun,serif');
    const error=node('div','','color:#96372c');
    dialog.append(panel);panel.onclose=()=>panel.remove();panel.showModal();
    const close=()=>panel.close();
    const c=get(), target=identity(c), loc=locate(c), ver=version(), raw=localStorage.getItem(trackKey);
    const existing=read(c);
    function assertFresh(){
       if(get().isGenerating())throw Error('请等待本轮生成结束');
       if(!target||!panel.open||target!==identity(get())||ver!==version()||raw!==localStorage.getItem(trackKey))
          throw Error('聊天、资料或候选已变化，请重新打开');
    }
    async function store(next){
       await navigator.locks.request(trackKey,()=>{
         assertFresh();
         const rows=load().filter(x=>x.target!==target);
         if(next)rows.push(next);
         invalidate();localStorage.setItem(trackKey,JSON.stringify(rows));
       });
       close();refresh();
    }
    if(existing)button('off','停用并恢复手动模式',async()=>{
        if(confirm('清除此聊天的模拟状态记录？手动发布版本保留。'))await store(null);
    });
    try{
       assertFresh();
       if(!loc||loc.end!==c.chat.length-1)throw Error('请等待已选回复完整落地');
       const track=existing||beginTrack(c,frame.contentWindow.lcpAtlas());
       const proof=await digest(c,loc);
       const row=track.rows.find(r=>r.key===loc.key&&r.proof===proof);
       const prev=locate(c,'swipe');
       const prior=prev&&track.rows.find(r=>r.key===prev.key&&r.proof);
       const validPrior=prior&&prior.proof===await digest(c,prev)?prior:null;
       const base=existing?Math.min(...track.rows.map(r=>r.end)):loc.end;
       assertFresh();
       node('div',track.name+'　·　'+c.chatId,'font-size:12px;color:#756958;margin:8px 0');
       node('div','消息索引 '+loc.end+'　候选 '+(c.chat[loc.end].swipe_id+1)+'　'+(row?'已确认':'未确认'),'font-weight:bold');
       node('div',c.chat[loc.end].mes.slice(0,100),'color:#665d51;font-size:12px');
       if(existing&&!validPrior&&loc.end!==base)throw Error('前驱未确认或正文已改变。请先恢复有效前驱。');
       if(!existing)node('p','启用时冻结本档案集内全部开放地点的 LCP 公开事实。每次选中新回复后，在这里模拟卡侧确认。未确认时暂停取材。');
       node('div','可用地点　'+track.places.map(p=>p.name).join('、'));
       const state=row||validPrior;
       const actor=field('actor','观察者 ID（切换人物需重新确认）',null,state?.actor||'observer');
       const place=field('place','确认已到达或仍停留的位置',track.places.map(p=>[p.id,p.name]),state?.place||frame.contentWindow.lcpDraft()?.place?.id);
       if(!place.value)place.selectedIndex=0;
       const slot=field('slot','动态事实槽',[]);
       const mode=field('mode','本次变化（以紧邻前驱为基准）',[['keep','沿用前驱状态'],['replace','确认新描述'],['conflict','冲突未决，暂时省略'],['reset','确认恢复静态描述']]);
       const text=field('text','新描述（公开、已核实）',null,'');text.maxLength=100;
       const details=node('div','','color:#275e4c;margin-top:10px;white-space:pre-line;font-size:13px');
       const update=()=>{
         const room=track.places.find(p=>p.id===place.value);
         slot.replaceChildren(...room.facts.map(f=>new Option(f.id+' · '+f.tag,f.id)));
         details.textContent=(state?.state.positions.map(x=>x.actor+' @ '+x.place).join('　')||'')+'\n'+room.facts.map(f=>{
            const o=state?.state.overrides.find(y=>y.place===room.id&&y.slot===f.id);
            return f.id+'　'+(o?o.text??'冲突未决':f.text);
         }).join('\n');
       };
       place.onchange=update;update();
       mode.onchange=()=>{text.disabled=mode.value!=='replace'};mode.onchange();
       node('div','只记录已成立的状态，不把意向当作移动。重写本候选会使依赖它的后续快照失效。','font-size:12px;color:#816342;margin-top:10px');
       button('commit',existing?'确认本候选':'启用并确认起点',async()=>{
          if(row&&!confirm('从前驱重新确认本候选？本候选的旧变化和依赖它的后续记录将失效。'))return;
          assertFresh();
          if(await digest(get(),loc)!==proof)throw Error('已选历史发生变化');
          await store(commit(track,loc,proof,validPrior,{actor:actor.value.trim(),place:place.value,slot:slot.value,mode:mode.value,text:text.value.trim()}));
       });
       if(row)button('fork','从本候选建立分支',async()=>{
          const b=await import('/scripts/bookmarks.js');
          assertFresh();
          const name=await b.createBranch(loc.end,{swipeId:c.chat[loc.end].swipe_id});
          if(!name)throw Error('创建分支失败');
          assertFresh();
          close();dialog.close();
          await get().openCharacterChat(name);
          const child=get(), childLoc=locate(child), childTarget=identity(child);
          if(!childTarget||child.chatId!==name||!childLoc||await digest(child,childLoc)!==proof)
             throw Error('新分支无法核对来源，保持未绑定');
          await navigator.locks.request(trackKey,()=>{
             if(identity(get())!==childTarget||raw!==localStorage.getItem(trackKey)||read(child))throw Error('分支已变化，不继承');
             const rows=load();rows.push(forkTrack(track,childTarget,row));
             invalidate();localStorage.setItem(trackKey,JSON.stringify(rows));
          });
       });
    }catch(e){error.textContent=e.message}
    button('cancel','关闭',close);
 };
}
