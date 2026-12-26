import {createSceneActing} from './scene-acting.mjs';
import {createSceneSession,compileOwners} from './scene-v02.mjs';
import {mount,current} from './publication-ui.js';
import {verifySave} from './save-check.mjs';
import {createPromptGuard} from './prompt-guard.mjs';
import {identity,storageKey} from './publication.mjs';
import {mountTrack,tracking} from './continuity-ui.js';
import {digest,trackKey} from './continuity.mjs';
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
const fixtures=window.__lcpFixtureRun===true;

// This build is exclusively for the isolated synthetic cards.
const get=()=>SillyTavern.getContext();
const events=[], reports=[], requests=[];
let generation=0,historyVersion=0;
const prompts=createPromptGuard(()=>identity(get()));
const guidance=createGuidance(get,()=>generation);
const cast=createCast(guidance);
const ledger=createLedger(()=>{runtime.resetRanking();dispatch.onInvalidate();guidance.clear();proposals.cancel();cast.cancel();session.invalidate()});
const dispatch=createDispatch(ledger,get,{quiet:()=>quietOnly||prompts.blocked()});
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
 return (m.remote||dispatch.canonActive())&&m.guidance&&m.scene&&!prompts.blocked()&&identity(c)?{chatId:c.chatId,stamp:generation}:null;
}});
const api=Object.freeze({checkCanon:ledger.checkCanon,sceneReceipt:acting.receipt,revokeSceneGrant:dispatch.revokeScene,showGrant:()=>removeBook?.showGrant?.()??{status:'unavailable'},verifySave:(s,opt)=>verifySave(ledger,s,opt),nextEpoch:ledger.nextEpoch,state:ledger.state,invalidate(...args){const r=ledger.invalidate(...args);if(r.status==='unbound')dispatch.interrupt();return r},...dispatch.api,...runtime.api,...prompts.api,
 async prepare(s,q){
   const run=++guideSeq,target=identity(get()),started=performance.now();
   const r=await runtime.api.prepare(s,q);
   if(run===guideSeq&&target===identity(get()))lastGuide={elapsedMs:Math.round(performance.now()-started),status:r.status,reason:r.fallbackReason||r.reason,mode:r.mode,keyFacts:r.keyFactCount??0,factsSkipped:r.keyFactSkipped?.length??0,people:r.matchedPeople??r.focus?.length??0,sources:r.matchedSources??r.refs?.length??0};
   return r;
 },
 bind(s){
   const current=ledger.matches(s),r=runtime.api.bind(s);
   if(r.status==='bound'&&!current){cardTarget=identity(get());dispatch.onBind(s)}
   if(r.status==='invalid'){dispatch.interrupt();dispatch.api.revokeGrant()}
   return r;
 },
 sync(s,p){
   const r=ledger.sync(s,p);
   if(r.status==='applied')dispatch.onSync(s);
   return r;
 },
 capabilities:()=>({...dispatch.capabilities(),apiMajor:1,cardHere:!!cardTarget&&cardTarget===identity(get())&&ledger.state().status==='ready',keyFacts:true,guidanceOnly:true,publicContext:true,lastGuide:lastGuide?{...lastGuide}:null,autoFocus:true,grantDiagnostics:true,verifySave:true,promptGuard:true,chatGrant:true,skipReasons:true,publicProfiles:true,prepare:true,corrections:true,modules:true,version:'0.24.0',perspectiveMemory:1,favoritePriority:1,rankingPreview:1,profileSections:1,canon:true,previewGuidance:true,eventsEnabled:true,rankCandidates:true,sceneOmission:acting.available(),audience:true,grantNavigation:true,callAccounting:true,snapshot:true,delta:true,recall:true})});
const world='harbor-demo', room='library';
// Two reviewed, public fixtures. No untrusted UI draft can become active.
const revisions=new Map([['v1','窗边是蓝色长桌 LCP_DESK_73。'],['v2','窗边是绿色矮桌 LCP_TABLE_26。']]);
let revision='v1';
function publish(worldId,version){
 if(worldId!==world||!revisions.has(version))return false;
 session.invalidate();generation++;revision=version;
 return true;
}
const owns=compileOwners([[world,room,'desk','LCP'],[world,room,'outside','external']]);
let activeOwner;
function readContext(route){
 if(prompts.blocked()||!runtime.api.effectiveSettings().scene)return null;
 if(!fixtures){
    if(!['normal','swipe','regenerate'].includes(route.generationType))return null;
    const t=tracking(get(),generation,route);
    return t===undefined?current(get(),generation):t;
 }
 const c=get(), card=c.characters[c.characterId];
 if(!c.chatId || card?.name!=='LCP_Orchid' || !card.description.includes('CARD_ORCHID_57'))return null;
 return {chatId:c.chatId,scope:{worldId:world,saveId:'synthetic',branchId:c.chatId,
   revisionId:String(generation),candidateId:'simulation',viewerId:'tester'}};
}
const session=createSceneSession({readContext,owns:(...args)=>fixtures?owns(...args):activeOwner?.(...args),
 timeoutMs:400,report:code=>reports.push(code),
 async getSceneView(anchor,signal){
   if(!fixtures){
     const state=readContext(anchor);
     if(!state)return null;
     if(state.loc&&await digest(get(),state.loc)!==state.proof)return null;
     if(signal.aborted)return null;
     activeOwner=state.owns;
     return state.view;
   }
   const text=get().chat.findLast(m=>m.is_user)?.mes||'';
   const cmd=text.match(/TEST_[A-Z]+/)?.[0];
   requests.push({cmd,id:anchor.requestId,type:anchor.generationType,swipe:anchor.swipeId});
   if(cmd==='TEST_ERROR')throw Error('simulated');
   if(cmd==='TEST_SLOW'||cmd==='TEST_STOP')await new Promise(r=>setTimeout(r,850));
   if(!['TEST_DESK','TEST_SLOW','TEST_STOP'].includes(cmd))return null;
   const fixtureContext=readContext();
   if(!fixtureContext || signal.aborted)return null;
   const {scope}=fixtureContext,binding={world,branch:scope.branchId,candidate:scope.candidateId};
   const fact={id:'desk',text:revisions.get(revision),tag:'space',source:'atlas:'+revision,visibility:'public',status:'confirmed'};
   return {schemaVersion:'0.2',scope,pack:{...binding,places:[{id:room,state:'open',name:'旧港阅览室',
     facts:[fact,{...fact,id:'outside',text:'LCP_FORBIDDEN_97'}]}]},turn:{...binding,place:room,previous:'hall',tags:[]}};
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
   events.push(name);generation++;session.invalidate();
 };
 listeners.push([c.eventTypes[name],fn]);
}
const attach=()=>{acting.attach(window);return session.attach(window)};
const disconnect=()=>{acting.disconnect();session.disconnect()};
if(fixtures)window.LCPTest={events,reports,requests,attach,disconnect,publish,lcPresentAtLoad:!!window.LoreCodex};
const invalidate=()=>{historyVersion++;generation++;session.invalidate()};
const onStorage=e=>{if(!e.key||e.key===settingsKey)runtime.changed();if(!e.key||e.key===storeKey){guidance.clear();proposals.cancel();cast.cancel()}if(!e.key||e.key===storageKey||e.key===trackKey)invalidate()};
const launch=document.createElement('button');
launch.id='lcp-sandbox-open';
launch.textContent='LC Plus · 场景档案（隔离测试）';
launch.className='menu_button';
launch.style.width='fit-content';
launch.onclick=()=>{
 const dialog=document.createElement('dialog');
 dialog.id='lcp-sandbox-editor';
 dialog.style.cssText='width:94vw;height:90vh;padding:8px;background:#ede8dc;color:#201d1a';
 const close=document.createElement('button');
 close.style.cssText='color:#66231c;background:#faf8f2;border:1px solid #baab90;border-radius:4px;cursor:pointer;padding:4px 14px;margin-bottom:4px';
 close.textContent='关闭预览';
 close.onclick=()=>dialog.close();
 const frame=document.createElement('iframe');
 frame.src=new URL('studio.html',import.meta.url).href;
 frame.title='LC Plus 离线场景档案';
 frame.style.cssText='width:100%;height:calc(100% - 35px);border:none';
 dialog.append(close,frame);
 if(!fixtures)mount({dialog,frame,get,invalidate,report:()=>reports.at(-1)});
 if(!fixtures)mountTrack({dialog,frame,get,invalidate,version:()=>historyVersion});
 dialog.onclose=()=>dialog.remove();
 document.body.append(dialog);
 dialog.showModal();
};
let started=false;
export function enable(){
 if(started)return;
 started=true;
 window.LCPlus=api;runtime.changed();
 removeBook=mountBook(get,()=>historyVersion,[habitat,memory,guidance.plugin,proposals,cast,dispatch.plugin,runtime.review,runtime.controls]);
 window.addEventListener('storage',onStorage);
 for(const [key,fn] of listeners)c.eventSource.on(key,fn);
 document.querySelector('#extensions_settings')?.prepend(launch);
 if(!fixtures)guidance.attach(window);
 attach();
}
export function disable(){
 removeBook?.();removeBook=null;
 prompts.clear();runtime.revokeTurns();dispatch.setEnabled(false);ledger.invalidate();if(window.LCPlus===api)delete window.LCPlus;
 started=false;
 window.removeEventListener('storage',onStorage);
 for(const [key,fn] of listeners)c.eventSource.removeListener(key,fn);
 proposals.cancel();cast.cancel();
 guidance.disconnect();
 launch.remove();
 document.querySelector('#lcp-sandbox-editor')?.remove();
 disconnect();
}
enable();
