// The shell is presentation only. Page IDs stay stable for card deep links.
const sections=[
 ['overview','总览',[]], ['people','人物',[1,2,4]], ['history','经历',[7,0]],
 ['acting','演绎',[3,5]], ['settings','设置',[6,8]]
];
const names=['手工记录','人物生境','记忆与成长','表演指导','成长提案','多人同场','模型设置','公开纪要','模块设置'];
const icons={
 book:'M12 6C9 4 6 4 2 4v15c4 0 7 0 10 2 3-2 6-2 10-2v-7M12 6v15M16 6h6m-3-3v6',
 close:'M5 5l14 14M19 5 5 19',
 moon:'M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z',
 sun:'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
 arrow:'M5 12h14m-6-6 6 6-6 6',
 mark:'M6 3h12v18l-6-4-6 4Z',
 pen:'M4 20l4-1L21 6l-3-3L5 16Z M14 7l3 3M12 20h9',
 list:'M4 5h16v14H4zM8 10h8m-8 4h5',
 focus:'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5m5-3a4 4 0 1 0 8 0 4 4 0 0 0-8 0'
};
function icon(id){
 return `<svg aria-hidden="true" class="glyph ${id}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[id]}"/></svg>`;
}
export function shell({html,index,src,c,world,b,caps,settings}){
 const [group]=sections.find(([, ,ids])=>ids.includes(index))||sections[0];
 const current=ok=>ok?'class="active" aria-current="page"':'';
 const session=html(c.chatId),name=html(c.characters?.[c.characterId]?.name||'本局档案');
 const status=(label,value,on,id)=>`<div><span>${label}</span><strong id="${id}" class="${on?'live':''}">${value}</strong></div>`;
 const position=`第 ${src.floor} 楼　候选 ${src.slot+1}`;
 return `<header><strong>${icon('book')}LC Plus</strong>
 <nav aria-label="本局档案">${sections.map(([key,label,ids])=>`<button id="nav-${key}" data-page="${ids[0]??-1}" ${current(group===key)}>${label}</button>`).join('')}</nav>
 <div class="tools"><button id="theme-book" aria-label="切换明暗" title="切换明暗">${icon('moon')}${icon('sun')}</button>
 <button id="close-book" aria-label="关闭" title="关闭">${icon('close')}</button></div></header>
 <div id="feedback" role="status"></div>
 <main><aside>
 <div class="session"><div class="eyebrow">${icon('mark')}当前聊天</div><h2>${name}</h2><button id="chat-name" aria-expanded="false" aria-controls="chat-id">${name}</button><small id="chat-id" title="${session}">${session}</small><span>${position}</span></div>
 <div class="signals">
 ${status('角色卡',world?'已同步':'未同步',!!world,'signal-card')}
 ${status('手工档案',b?'已绑定':'未创建',!!b,'signal-manual')}
 ${status('卡侧外发',!settings.remote?'已禁止':caps.modelStatus&&caps.modelStatus.state!=='ready'?caps.modelStatus.label:caps.extractGrantId?(caps.grantId?'指导与提炼':'仅提炼'):caps.grantId?'已启用':'未启用',settings.remote&&(caps.grantId||caps.extractGrantId),'signal-grant')}
 </div>
 <p class="warning" id="signal-emergency" ${settings.emergency?'':'hidden'}>紧急停用中</p>
 <nav class="sub" aria-label="功能页">${sections.flatMap(([key,,ids])=>ids.map(id=>`<button id="tab${id}" data-page="${id}" ${key===group?'':'hidden'} ${current(index===id)}>${names[id]}</button>`)).join('')}</nav>
 <button id="open-studio">场景档案</button><div class="rail-footer">LoreCodex Plus <span>v${html(caps.version)}</span></div>
 </aside><article id="content" tabindex="-1"></article></main>`;
}
const landscape=`<svg class="landscape" aria-hidden="true" viewBox="0 0 330 104" fill="currentColor">
 <circle cx="230" cy="33" r="19" fill="var(--accent)" opacity=".72"/>
 <path opacity=".13" d="M0 97 80 66 101 69 130 49 144 51 182 24 196 30 213 48 235 56 262 39 279 43 310 13 330 0V104H0Z"/>
 <path opacity=".21" d="M20 100 76 89 93 83 108 87 151 69 178 64 200 49 214 55 222 53 245 60 280 37 285 41 330 15V104H20Z"/>
 <path opacity=".36" d="M131 95 186 80 195 81 231 67 243 70 263 60 280 61 306 47 330 39V104H153L256 94 214 91Z"/>
 <path opacity=".63" d="M223 104 266 92 276 85 292 84 302 77 330 72V104Z"/>
 <path d="M120 31q6 0 9 4 1-5 7-7m9-7q4 0 6 3 1-4 5-5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
export function overview({html,b,world,active,settings,caps,items,guideStatus}){
 const r=caps.lastGuide;
 const row=(glyph,title,id,action,body)=>`<section><div class="row"><h3 class="grow">${icon(glyph)}${title}</h3><button id="${id}" class="link">${action}${icon('arrow')}</button></div>${body}</section>`;
 const recent=list=>list.map(e=>`<p class="recent">${html(e.text)}</p>`).join('');
 return `<div class="overview">
 <div class="front">${landscape}<h2>本局档案</h2><div id="card-status">${html(world?'卡侧已接入 · '+world:'卡侧未同步')}${settings.emergency?' · 紧急停用中':''}</div></div>
 ${row('focus','最近取材','jump-grant','模型设置',`<div id="guide-summary">${html(guideStatus)}</div>
 ${r?`<div class="metrics">${[['命中人物',r.people],['资料来源',r.sources],['关键约定',r.keyFacts],['耗时',r.elapsedMs+' ms']].map(([key,v])=>`<div><small>${key}</small><b>${html(v)}</b></div>`).join('')}</div><small>仅显示最近一次准备结果，正文是否采用由生成模型决定。</small>`:''}
 <div class="permit-line">自动调用　<span id="grant-summary">${html(caps.modelStatus&&caps.modelStatus.state!=='ready'?caps.modelStatus.label:caps.grantMessage+' · 提炼 '+caps.extractGrantMessage)}</span></div>`)}
 ${row('list','公开纪要','jump-history','查看纪要',recent(items.slice(0,2))||`<p>${!settings.recall?'召回已关闭，可在设置中启用。':world?'角色卡还未提交可见的公开经历。':'角色卡同步后，这里会显示最近的公开经历。'}</p>`)}
 ${row('pen','手工记录','jump-manual',b?'记录经历':'创建档案',b?recent(active.slice(-2).reverse())||'<p>尚无有效记录，可为当前候选记下已确认的事实。</p>':'<p>自行记录经历或编辑人物生境时，可创建本机档案。</p>')}
 </div>`;
}
export function manual({html,b,world}){
 return `<div id="manual-status"><h2>本机手工档案</h2>
 <small id="card-status">${html(world?'卡侧已接入 · '+world:'卡侧未同步')}</small><div id="journal-status">${b?'已绑定 · '+html(b.world):'尚未创建（可选）'}</div>
 ${b&&world&&b.world!==world?'<p>与卡侧世界 ID 不同，本机资料保持独立。</p>':''}</div>
 ${b?`<div class="row"><button id="fork">从此处分支</button><button id="export-journal">备份（含作者记录）</button></div>`:
 '<p>仅保存在当前浏览器。创建后可记录本轮经历、编辑人物生境。不会启用自动调用，也不会导入同世界的其他聊天。</p><label>世界 ID<input id="world" maxlength="80" placeholder="例如 harbor"></label><button id="bind" class="primary">创建本机手工档案</button><div role="alert" id="bind-error"></div>'}
 <details><summary>恢复备份${b?'与分支信息':''}</summary>
 ${b?`<p>存档　${html(b.root.slice(0,8))}　分支　${html(b.id.slice(0,8))}　父分支　${html(b.parent?.id?.slice(0,8)||'无')}</p>`:''}
 <label>恢复同一聊天的经历备份<input id="restore" type="file" accept=".json"></label>
 <small>备份含本机记录，请勿随静态档案分享。恢复会覆盖本地同一分支。</small></details>`;
}
export function onboarding(index,world,settings){
 const hint={1:'编辑人物的日常环境、习惯和演绎示例',2:'根据已确认的经历，记录人物的理解和关系变化',4:'从当前回复提取待确认的变化',3:'为下一次正文准备人物指导',5:'按在场人物各自的知情范围准备指导'}[index];
 if(index===7)return `<h2>公开纪要</h2><p>${!settings.recall?'召回已关闭，可在模块设置中启用。':'等待角色卡同步当前聊天。没有联动的角色卡也可以使用手工记录。'}</p><button data-page="${!settings.recall?8:0}">${!settings.recall?'模块设置':'手工记录'}</button>`;
 return `<h2>${names[index]}</h2><p>${hint}，需要先创建本机手工档案。</p><button data-page="0" class="primary">前往创建</button>
 <div class="note">${world?'角色卡已同步，可直接查看公开纪要或设置模型。':'如果角色卡支持自动取材，同步后即可使用，无需创建手工档案。'}</div>
 <div class="row"><button data-page="7">公开纪要</button><button data-page="6">模型设置</button></div>`;
}
