// Independent browser extension prototype. No automatic inputs or prompt writes.
(() => {
  'use strict';
  const key = 'LCPlusScenePreview';
  if (Object.hasOwn(globalThis, key)) return;
  const usable = s => typeof s === 'string' && s.trim().length > 0;
  function preview(pack, turn) {
    const skip = reason => ({text:'', sources:[], reason});
    if (!pack || !turn || !['world','branch','candidate'].every(k =>
      usable(turn[k]) && turn[k] === pack[k])) return skip('未绑定或分支、候选不符');
    if (!usable(turn.place) || !Array.isArray(pack.places)) return skip('缺少已确认位置');
    const matches = pack.places.filter(p => p?.id === turn.place && p.state === 'open');
    if (matches.length !== 1) return skip('地点未开放、未登记或不唯一');
    const p = matches[0];
    if (!usable(p.name) || !Array.isArray(p.facts)) return skip('缺少场景资料');
    const entering = turn.previous !== turn.place;
    const relevant = Array.isArray(turn.tags) ? turn.tags : [];
    const rows = p.facts.filter(f => f?.visibility === 'public' && f.status === 'confirmed'
      && usable(f.source) && usable(f.text) && f.text.length <= 100
      && !/[\r\n<>]/.test(f.text) && (f.changed === true || relevant.includes(f.tag)
      || (entering && f.tag === 'space')));
    rows.sort((a,b) => Number(!!b.changed)-Number(!!a.changed));
    const chosen = [], seen = new Set();
    for (const row of rows) {
      if (seen.has(row.text)) continue;
      if (chosen.reduce((n,f)=>n+f.text.length,0)+row.text.length>145) continue;
      chosen.push(row);seen.add(row.text);
      if (chosen.length===2) break;
    }
    if (!chosen.length) return skip('无相关变化，省略环境');
    return {text:'【场景参考 · '+p.name+'】'+chosen.map(x=>x.text).join(' '),
      sources:chosen.map(x=>x.source),reason:'只读预览，未注入'};
  }
  Object.defineProperty(globalThis,key,{value:Object.freeze({preview}),configurable:true});
})();
