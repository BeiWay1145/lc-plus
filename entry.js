import {createSceneActing} from './scene-acting.mjs';
import {createSceneSession} from './scene-v02.mjs';
import {mount,current} from './publication-ui.js';
import {verifySave} from './save-check.mjs';
import {createPromptGuard} from './prompt-guard.mjs';
import {identity,storageKey} from './publication.mjs';
import * as host from '/script.js';
import {modelSettingsKey} from './model-settings.mjs';

import {mountBook} from './book.mjs';
import {habitat} from './habitat.mjs';
import {memory} from './memory.mjs';
import {createGuidance} from './guidance.mjs';
import {storeKey} from './journal.mjs';
import {createProposals} from './proposals.mjs';
import {createCast} from './cast.mjs';
const proposals=createProposals();
import {createLedger} from './ledger.mjs';
import {createDispatch} from './dispatch.mjs';
import {createRuntime,settingsKey} from './runtime.mjs';
let removeBook;
// 1.18 exports the generation check from script.js only. Never patch the host.
function get(){
 const ctx=SillyTavern.getContext();
 if(typeof ctx.isGenerating==='function')return ctx;
 return Object.create(ctx,{isGenerating:{value:()=>typeof host.isGenerating!=='function'||host.isGenerating()!==false}});
}
const reports=[];
let generation=0,historyVersion=0;
const prompts=createPromptGuard(()=>identity(get()));
const guidance=createGuidance(get,()=>generation);
const cast=createCast(guidance);
let bindingSeq=0;
const ledger=createLedger(()=>{bindingSeq++;runtime.resetRanking();dispatch.onInvalidate();guidance.clear();proposals.cancel();cast.cancel();session.invalidate()});
const dispatch=createDispatch(ledger,get,{checkPrompt:prompts.api.checkPrompt,quiet:()=>quietOnly||prompts.blocked()});
const runtime=createRuntime({isQuiet:()=>quietOnly||prompts.blocked(),ledger,dispatch,guidance,get,checkPrompt:prompts.api.checkPrompt,reset:()=>{session.invalidate();proposals.cancel();cast.cancel();dispatch.reset()}});
let lastGuide,guideSeq=0,cardTarget,quietOnly=false;
const acting=createSceneActing({advise:dispatch.adviseScene,
 resolveCanon(ctx,scene){
   const rule=cardTarget===identity(get())?ledger.sceneRule(ctx.corpusId,scene.nodeId):null;
   return {...rule,authorized:dispatch.canonActive()};
 },
 consumeCanon:dispatch.revokeScene,
 read(){
 const m=runtime.api.effectiveSettings(),c=get();
 return m.guidance&&m.scene&&!quietOnly&&!prompts.blocked()&&identity(c)?
   {chatId:c.chatId,stamp:generation,bindingSeq,remote:m.remote,epoch:ledger.state().scope?.epoch,authorized:dispatch.canonActive()}:null;
}});
const api=Object.freeze({checkCanon:ledger.checkCanon,sceneReceipt:acting.receipt,subscribeSceneReview:acting.subscribe,revokeSceneGrant:dispatch.revokeScene,showGrant:()=>removeBook?.showGrant?.()??{status:'unavailable'},verifySave:(s,opt)=>verifySave(ledger,s,opt),nextEpoch:ledger.nextEpoch,state:ledger.state,invalidate(...args){const r=ledger.invalidate(...args);if(r.status==='unbound')dispatch.interrupt();return r},...dispatch.api,...runtime.api,...prompts.api,
 async prepare(s,q){
   const run=++guideSeq,target=identity(get()),started=performance.now();
   const r=await runtime.api.prepare(s,q);
   if(run===guideSeq&&target===identity(get()))lastGuide={elapsedMs:Math.round(performance.now()-started),status:r.status,reason:r.fallbackReason||r.reason,mode:r.mode,keyFacts:r.keyFactCount??0,factsSkipped:r.keyFactSkipped?.length??0,people:r.matchedPeople??r.focus?.length??0,sources:r.matchedSources??r.refs?.length??0};
   return r;
 },
 bind(s){
   const current=ledger.matches(s),r=runtime.api.bind(s);
   if(r.status==='bound'&&!current){cardTarget=identity(get());dispatch.onBind(s)}
   if(r.status==='invalid'){dispatch.interrupt();dispatch.reset()}
   return r;
 },
 sync(s,p){
   const r=ledger.sync(s,p);
   if(r.status==='applied')dispatch.onSync(s);
   return r;
 },
 capabilities:()=>({...dispatch.capabilities(),apiMajor:1,cardHere:!!cardTarget&&cardTarget===identity(get())&&ledger.state().status==='ready',keyFacts:true,guidanceOnly:true,publicContext:true,contextReceipt:1,sceneReview:1,lastGuide:lastGuide?{...lastGuide}:null,autoFocus:true,grantDiagnostics:true,verifySave:true,promptGuard:true,chatGrant:true,skipReasons:true,publicProfiles:true,prepare:true,corrections:true,modules:true,version:'0.28.1',unifiedModel:1,perspectiveMemory:1,favoritePriority:1,rankingPreview:1,profileSections:1,canon:true,previewGuidance:true,eventsEnabled:true,rankCandidates:true,sceneOmission:acting.available(),audience:true,grantNavigation:true,callAccounting:true,snapshot:true,delta:true,recall:true})});
let activeOwner;
function readContext(route){
 if(prompts.blocked()||!runtime.api.effectiveSettings().scene||!['normal','swipe','regenerate'].includes(route.generationType))return null;
 return current(get(),generation);
}
const session=createSceneSession({readContext,owns:(...args)=>activeOwner?.(...args),
 timeoutMs:400,report:code=>{reports[0]=code},
 async getSceneView(anchor,signal){
   const state=readContext(anchor);
   if(!state||signal.aborted)return null;
   activeOwner=state.owns;
   return state.view;
 }});
const c=get(), listeners=[
 [c.eventTypes.CHAT_COMPLETION_PROMPT_READY,prompts.prompt],
 [c.eventTypes.GENERATE_AFTER_DATA,prompts.assembled]
].filter(([key])=>key);
for(const name of ['CHAT_CHANGED','CHAT_RENAMED','CHAT_CREATED','MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_UPDATED','MESSAGE_DELETED',
 'MESSAGE_SWIPE_DELETED','GENERATION_STOPPED','GENERATION_STARTED','MESSAGE_RECEIVED','GENERATION_ENDED']){
 if(!c.eventTypes[name])continue;
 const fn=(type,options,dryRun)=>{
   if(name==='GENERATION_STARTED'&&dryRun===true)return;
   if(name==='GENERATION_STARTED'){
     if(type==='swipe'||type==='regenerate')dispatch.interrupt();
     const overlap=prompts.start(type);
     quietOnly=type==='quiet'&&!overlap;
     if(overlap)guidance.clear();
   }
   if(['CHAT_CHANGED','CHAT_CREATED','CHAT_RENAMED'].includes(name)){
     acting.clear();dispatch.notices.reset();
     const panel=document.getElementById('lcp-book');
     if(!panel?.dataset.forking)panel?.close();
   }
   if(['GENERATION_STOPPED','CHAT_CHANGED','CHAT_CREATED','CHAT_RENAMED'].includes(name))prompts.clear();
   if(name==='GENERATION_ENDED'&&!prompts.blocked())prompts.clear();
   if(['CHAT_CHANGED','CHAT_RENAMED','CHAT_CREATED','MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_DELETED','MESSAGE_SWIPE_DELETED','GENERATION_STOPPED'].includes(name)){guideSeq++;lastGuide=null}
   if(!name.startsWith('GENERATION_'))historyVersion++;
   if(['CHAT_CHANGED','CHAT_RENAMED','CHAT_CREATED','MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_DELETED','MESSAGE_SWIPE_DELETED','GENERATION_STOPPED'].includes(name))runtime.changed();
   if(!name.startsWith('GENERATION_')||name==='GENERATION_STOPPED')ledger.invalidate();
   if(['CHAT_CHANGED','CHAT_RENAMED','CHAT_CREATED','MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_UPDATED','MESSAGE_DELETED','MESSAGE_SWIPE_DELETED','GENERATION_STOPPED','MESSAGE_RECEIVED'].includes(name))guidance.clear();
   else guidance.cancel();
   proposals.cancel();cast.cancel();
   acting.invalidate();
   if((name==='GENERATION_ENDED'&&!quietOnly)||['GENERATION_STOPPED','CHAT_CHANGED','MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_DELETED'].includes(name))dispatch.revokeScene();
   if(name==='GENERATION_ENDED'||name==='GENERATION_STOPPED')quietOnly=false;
   generation++;session.invalidate();
 };
 listeners.push([c.eventTypes[name],fn]);
}
const attach=()=>{acting.attach(window);return session.attach(window)};
const disconnect=()=>{acting.disconnect();session.disconnect()};
const invalidate=()=>{historyVersion++;generation++;session.invalidate()};
const onStorage=e=>{if(!e.key||e.key===modelSettingsKey){dispatch.reload();guidance.clear();proposals.cancel();cast.cancel();document.querySelector("#lcp-book")?.close()}if(!e.key||e.key===settingsKey)runtime.changed();if(!e.key||e.key===storeKey){guidance.clear();proposals.cancel();cast.cancel()}if(!e.key||e.key===storageKey)invalidate()};
function openStudio(){
 const dialog=document.createElement('dialog');
 dialog.id='lcp-studio';
 dialog.style.cssText='width:94vw;height:90vh;padding:8px;background:#ede8dc;color:#201d1a;grid-template-columns:auto 1fr auto;align-items:center;grid-template-rows:auto minmax(0,1fr);gap:4px';
 const close=document.createElement('button');
 close.style.cssText='color:#66231c;background:#faf8f2;border:1px solid #baab90;border-radius:4px;cursor:pointer;padding:4px 14px;margin-bottom:4px';
 close.textContent='关闭编辑器';
 close.onclick=()=>dialog.close();
 const frame=document.createElement('iframe');
 frame.src=new URL('studio.html',import.meta.url).href;
 frame.title='LC Plus 场景档案';
 frame.style.cssText='width:100%;height:100%;grid-column:1/-1;border:none';
 dialog.append(close,frame);
 mount({dialog,frame,get,invalidate,report:()=>reports.at(-1)});

 dialog.onclose=()=>dialog.remove();
 document.body.append(dialog);
 dialog.showModal();dialog.style.display="grid";
};
let started=false;
export function enable(){
 if(started)return;
 started=true;
 window.LCPlus=api;runtime.changed();dispatch.notices.start();
 removeBook=mountBook(get,()=>historyVersion,[habitat,memory,guidance.plugin,proposals,cast,dispatch.plugin,runtime.review,runtime.controls],{openStudio,manualModel:dispatch.manualModel});
 window.addEventListener('storage',onStorage);
 for(const [key,fn] of listeners)c.eventSource.on(key,fn);

 guidance.attach(window);
 attach();
}
export function disable(){
 dispatch.notices.dispose();removeBook?.();removeBook=null;
 prompts.clear();runtime.revokeTurns();dispatch.setEnabled(false);ledger.invalidate();if(window.LCPlus===api)delete window.LCPlus;
 started=false;
 window.removeEventListener('storage',onStorage);
 for(const [key,fn] of listeners)c.eventSource.removeListener(key,fn);
 proposals.cancel();cast.cancel();
 guidance.disconnect();

 document.querySelector('#lcp-studio')?.remove();
 disconnect();
}
enable();
