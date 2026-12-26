// Recompute from the active, ordered branch. Dropping a correction restores the old dispute.
export function knowledge(notes,from,to){
 const pair=notes.filter(n=>n.from===from&&n.to===to);
 const limits=pair.filter(n=>n.kind==='boundary');
 const eligible=pair.filter(n=>n.kind!=='boundary'&&n.visibility==='public'&&n.mode==='witness');
 const groups=new Map(),states=new Map();
 for(const n of eligible){
   if(!n.slot){states.set(n.id,'有效');continue}
   let rows=groups.get(n.slot)||[];
   if(n.replace){
     for(const prev of rows)states.set(prev.id,'已被更正');
     rows=[];
   }
   rows.push(n);groups.set(n.slot,rows);
 }
 let conflicts=0;
 for(const rows of groups.values()){
   const conflict=new Set(rows.map(n=>n.text)).size>1;
   if(conflict)conflicts++;
   for(const n of rows)states.set(n.id,conflict?'冲突待核':n===rows.at(-1)?'有效':'重复依据');
 }
 return {limits,states,conflicts,known:eligible.filter(n=>states.get(n.id)==='有效')};
}
