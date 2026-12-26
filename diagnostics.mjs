import {digest} from './continuity.mjs';

const valid=s=>s!==null&&typeof s==='object'&&!Array.isArray(s);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export const states={
  unbound:['未绑定','没有可核对的单人聊天或未授权此卡。'],
  unavailable:['MVU 不可用','请检查酒馆助手与 MVU 是否已加载。'],
  unknown:['候选未确定','等待正文与候选落地。不会把未知下标当作 0。'],
  busy:['解析进行中','检测到 MVU 正在执行额外解析，尚不能证明目标候选已提交。'],
  generating:['正在生成','正文尚未稳定，请在生成结束后重新核验。'],
  pending:['等待写回核验','已观察到写前事件，不能据此认定提交成功。'],
  stopped:['生成曾中断','可能有迟到写入。暂停取材，保留当前状态。'],
  missing:['当前候选缺槽','没有对应的变量快照。可能尚未写回，不能断定请求被跳过。'],
  mismatch:['核验不一致','正文、历史、候选或变量与记录不符。请检查来源，不沿用旧值。'],
  invalid:['缺少可用字段','当前槽不符合本卡公开视图的读取条件。'],
  historical:['有快照 · 提交未知','当前槽可读，但没有匹配的本地提交记录。不能确认本轮解析是否成功。'],
  ready:['已核验','选中正文、历史摘要和公开状态与已有记录匹配。'],
  changed:['核验期间发生变化','已丢弃旧结果。请在当前候选稳定后再核验。'],
  error:['读取失败','没有采用上一次的结果。请检查适配器与本地记录。']
};

// No setter or recovery callback. The adapter owns consent and public projection.
export async function diagnose(sample,hash=digest){
 const start=sample();
 const {c,target,tracking,api,project,epoch,stopped,pending,busy,generating}=start;
 const floor=c.chat.findLastIndex(m=>!m.is_user&&!m.is_system);
 const m=c.chat[floor], i=m?.swipe_id;
 const total=m?.swipes?.length??0;
 const candidate=Number.isSafeInteger(i)&&i>=0&&i<total;
 const base={floor,last:c.chat.length-1,index:candidate?i:null,total,chat:target?c.chatId:'—',
    mode:c.extensionSettings?.mvu_settings?.更新方式||'未知',source:'—',slot:'未读取',api:'未读取',
    proof:'未核对',receipt:'未读取',previous:'—',siblings:[]};
 const end=(status,details={})=>({...base,...details,status});
 if(!target)return end('unbound');
 if(!api)return end('unavailable');
 if(!candidate)return end(generating?'generating':'unknown');
 const key=JSON.stringify([floor,i,m.send_date]);
 const row=tracking?.rows.find(x=>x.key===key);
 const raw=m.variables?.[i]?.stat_data;
 const prev=c.chat.findLastIndex((x,n)=>n<floor&&!x.is_system&&!x.is_user);
 const a=api(floor);
 const projection=project(raw);
 const data={source:'variables['+i+'].stat_data',slot:valid(raw)?'有快照':'缺失',
   api:same(a,raw)?(valid(raw)?'同槽一致':'均为空'):'不一致',
   previous:prev<0?'无':'#'+prev,receipt:row?'找到记录':'无对应记录',
   siblings:m.swipes.map((_,n)=>({index:n,present:valid(m.variables?.[n]?.stat_data)}))};
 if(stopped)return end('stopped',data);
 if(busy)return end('busy',data);
 if(generating)return end('generating',data);
 if(pending)return end('pending',data);
 if(m.mes!==m.swipes[i]||!m.send_date||!same(a,raw))return end('mismatch',data);
 if(!valid(raw))return end(row?'mismatch':'missing',data);
 if(!projection)return end('invalid',data);
 const proof=await hash(c,{end:floor});
 const after=sample(),tail=after.c.chat[floor];
 if(epoch!==after.epoch||after.target!==target||after.c.chat.length!==base.last+1||
    after.tracking?.epoch!==tracking?.epoch||tail?.swipe_id!==i||tail?.mes!==tail?.swipes?.[i]||
    !same(after.project(tail?.variables?.[i]?.stat_data),projection)||after.pending||
    after.stopped||after.generating||after.busy||!after.api||!same(after.api(floor),tail.variables?.[i]?.stat_data)||
    proof!==await hash(after.c,{end:floor}))return end('changed');
 if(!row)return end('historical',{...data,proof:'无历史依据'});
 const matches=row.proof===proof&&same(row.raw,projection);
 return end(matches?'ready':'mismatch',{...data,proof:proof===row.proof?'前缀匹配':'前缀已变',
    receipt:matches?'匹配':'记录不符',verifiedAt:matches?row.verifiedAt:null});
}
