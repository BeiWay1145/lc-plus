// The caller reads a fresh persisted projection. Never accept an in-memory save promise as proof.
export async function verifySave(ledger,scope,options={}){
 const {expected,readBack,signal,timeoutMs=5000}=options;
 if(!ledger.matches(scope))return {status:'stale'};
 if(typeof readBack!=='function'||expected?.commitId!==scope.commitId||expected?.candidateId!==scope.candidateId||
   !Number.isSafeInteger(expected?.revision)||expected.revision<0||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)
   return {status:'invalid'};
 if(signal?.aborted)return {status:'cancelled'};
 const bound={...scope},revision=expected.revision,control=new AbortController();
 const cancel=()=>control.abort('cancelled');
 signal?.addEventListener('abort',cancel,{once:true});
 const timer=setTimeout(()=>control.abort('timeout'),timeoutMs);
 try{
   const aborted=new Promise(resolve=>control.signal.addEventListener('abort',()=>resolve(null),{once:true}));
   const saved=await Promise.race([aborted,Promise.resolve().then(()=>readBack(control.signal))]);
   if(control.signal.aborted)return {status:control.signal.reason};
   if(!ledger.matches(bound))return {status:'stale'};
   if(!saved)return {status:'unavailable'};
   const verified=saved.commitId===bound.commitId&&saved.candidateId===bound.candidateId&&saved.revision===revision;
   return {status:verified?'verified':'mismatch'};
 }catch{return {status:control.signal.reason??(ledger.matches(bound)?'failed':'stale')}}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel)}
}
