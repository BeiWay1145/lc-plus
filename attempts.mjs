/** Read-only eligibility. The caller owns authoritative events and the actual variable store. */
const keys=['world','binding','branch','prefix','message','candidate','body','base','permission'];
const valid=x=>keys.every(k=>typeof x?.[k]==='string'&&x[k].length>0);
const match=(x,y)=>valid(x)&&valid(y)&&keys.every(k=>x[k]===y[k]);
export function createAttempts(){
 let epoch=0, active, receipt,reason='unknown';
 function invalidate(why='unknown'){
    epoch++;active=receipt=undefined;reason=why;
 }
 function begin(anchor,attempt){
    invalidate();
    if(!valid(anchor)||typeof attempt!=='string'||!attempt)return null;
    reason='pending';
    active=Object.freeze({anchor:Object.freeze({...anchor}),attempt,epoch});
    return active;
 }
 function finish(ticket,anchor,{status,committed,reread}){
    if(!ticket||ticket!==active||ticket.epoch!==epoch)return false;
    if(!match(ticket.anchor,anchor)){invalidate();return false}
    if(status!=='committed'){
       invalidate(['failed','skipped','stopped'].includes(status)?status:'unknown');
       return false;
    }
    if(typeof committed!=='string'||!committed||reread!==committed){
       invalidate('mismatch');return false;
    }
    receipt={...ticket,value:committed,changed:anchor.base!==committed};
    active=undefined;reason='ready';return true;
 }
 function read(anchor,slot){
    if((active||receipt)&&!match((active||receipt).anchor,anchor))invalidate();
    if(receipt&&slot!==receipt.value)invalidate('mismatch');
    return receipt?{reason,changed:receipt.changed,attempt:receipt.attempt}:{reason};
 }
 return {begin,finish,read,invalidate};
}
