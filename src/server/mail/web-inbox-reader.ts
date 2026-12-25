import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {preparedWebArchiveSchema} from '../../shared/remote/mail.js';
import type {ChromeNode,ChromeSnapshot} from '../../shared/chrome-browser.js';
import {isMailGroup,sameGmailExcerpt,sameLetter,verifiedLetter} from '../../shared/webmail-identity.js';
import {readWebmailDocument,webmailSite,type WebmailDocument} from '../../shared/webmail-document.js';
import {hasWebmailLayout} from '../../shared/webmail-presentation.js';
import type {WebmailBody,WebmailPart,WebmailProvider,WebmailRow} from '../../shared/webmail.js';
import {DailyChromeCapture} from '../browser/daily-chrome/capture.js';
import type {DailyChromeHost} from '../browser/daily-chrome/host.js';
import type {DailyChromeSource} from '../browser/daily-chrome/source.js';
import {MailError} from './errors.js';
import type {MailService} from './service.js';
import {preparedWebmailBody} from './web-presentation.js';

type Mail=Pick<MailService,'webArchive'|'mailboxChanged'>;
type Room=ReturnType<Mail['webArchive']['list']>[number];
type View={snapshot:ChromeSnapshot;doc:WebmailDocument;version:number};
const unavailable=new Error('Inbox source changed'),timeoutError=new Error('Inbox wait timed out');

// Virtual lists only create nodes near the viewport. Keep the private inbox
// and reader at the same size. Native feedback scrolls the verified node
// into view and hit-tests it; no positional guesses or user tab scrolling.
export const inboxViewport=(provider:WebmailProvider)=>({width:1280,height:provider==='qq'?1920:1280});

export const inboxStamp=(page:DailyChromeSource)=>JSON.stringify([
 page.state.documentId,page.state.url,page.capture.version,page.capture.revision,
]);

export function inboxView(page:DailyChromeSource,provider:WebmailProvider,listOnly:boolean,limit=20):View|undefined{
 if(page.closed||page.state.error||webmailSite(provider,page.state.url)==='login')throw unavailable;
 const snapshot=page.snapshot();
 if(!snapshot.projection?.canonical||snapshot.documentId!==page.state.documentId||
    webmailSite(provider,page.state.url)!=='mail'||webmailSite(provider,snapshot.url)!=='mail'||
    new URL(page.state.url).origin!==new URL(snapshot.url).origin)return;
 // QQ includes digest groups in its list, but they are not individual
 // letters. Read a little farther to fill a 20-letter head when possible.
 const doc=readWebmailDocument(provider,snapshot,provider==='qq'?Math.max(40,limit):limit,{listOnly});
 if(provider==='qq')doc.rows=doc.rows.filter(r=>!isMailGroup(r)).slice(0,limit);
 return {snapshot,doc,version:page.capture.version};
}

export function inboxHead(doc:WebmailDocument){
 return doc.state==='list'&&['收件箱','Inbox'].includes(doc.folder??'')&&!doc.previous&&!doc.scroll?.top&&doc.rows.length>0;
}

// A trusted row can still contain stars, checkboxes, ads and attachment actions.
// Target only the plain subject node, never the middle of a row.
type Intent='prefetch'|'open';
function subjectTarget({doc,snapshot}:View,row:WebmailRow,intent:Intent){
 const rootId=doc.targets.get(row.key),subjectId=doc.subjectIds?.get(row.key);
 const live=doc.rows.find(r=>r.key===row.key);
 if(!rootId||!subjectId||!live||isMailGroup(live)||!sameGmailExcerpt(row,live))return;
 if(intent==='prefetch'&&(live.unread||!doc.confirmedRead?.has(row.key)))return;
 const matches:number[]=[];
 const blocked=(n:ChromeNode)=>n.frameDocumentId||n.unsupported||n.modal||
  /^(link|button|checkbox|switch|menuitem)$/.test(n.attrs?.role??'')||
  n.attrs?.['aria-disabled']==='true'||n.attrs?.['aria-hidden']==='true'||'contenteditable'in(n.attrs??{})||
  'disabled'in(n.attrs??{})||'hidden'in(n.attrs??{})||'inert'in(n.attrs??{})||
  n.style?.display==='none'||n.style?.visibility==='hidden'||n.style?.['pointer-events']==='none';
 // The provider can split a title across highlights and text nodes. Only
 // join passive descendants of the exact title selected by the parser.
 function title(n:ChromeNode):string|undefined{
  if(blocked(n)||n.tag&&!['div','span','b','strong','u','em','i','mark','font','small','td'].includes(n.tag))return;
  let result=n.text??'';
  for(const child of n.children??[]){
   const part=title(child);
   if(part===undefined)return;
   result+=part;
  }
  return result;
 }
 function visit(n:ChromeNode,inRow=false){
  if(n.frameDocumentId||n.unsupported||n.modal)return;
  if(inRow||n.id===rootId){
   if(blocked(n))return;
   if(n.id===subjectId){
    if(title(n)?.replace(/\s+/g,' ').trim()===row.subject)matches.push(n.id);
    return;
   }
   if(!['div','tr','table','td','li','span','b','strong','u','em','tbody'].includes(n.tag??''))return;
   inRow=true;
  }
  for(const child of n.children??[])visit(child,inRow);
 }
 for(const node of snapshot.nodes)visit(node);
 return matches.length===1?matches[0]:undefined;
}

// The reader owns at most one disposable page. It never adopts the observer,
// any visible tab or a restored reader. A timeout never repeats input.
type WaitTarget={row:WebmailRow;intent:Intent}&({want:'list'}|{want:'message';list:View});
function waitFor(page:DailyChromeSource,room:Room,signal:AbortSignal,target:WaitTarget){
 const {want}=target;
 return new Promise<View>((resolve,reject)=>{
  let pending:ReturnType<typeof setTimeout>|undefined,lastStamp='',due=0;
  let grace:ReturnType<typeof setTimeout>|undefined,settled=false;
  const off=page.subscribe(wake);
  const timeout=setTimeout(()=>{cleanup();reject(timeoutError);},12_000);
  timeout.unref();
  function cleanup(){
   clearTimeout(timeout);clearTimeout(grace);clearTimeout(pending);off();signal.removeEventListener('abort',cancel);
  }
  function cancel(){cleanup();reject(unavailable);}
  function wake(){
   if(page.closed||page.state.error){cleanup();reject(new Error('Reader page unavailable'));return;}
   const stamp=inboxStamp(page);
   if(stamp===lastStamp)return;
   lastStamp=stamp;
   // The header and body can arrive in separate deltas. Let the actual
   // document settle, without starving a constantly changing mailbox.
   if(!pending)due=Date.now()+750;
   clearTimeout(pending);
   pending=setTimeout(()=>{
    pending=undefined;
    try{
     const view=inboxView(page,room.provider,want==='list',target.intent==='open'?100:20);
     if(!view)return;
     const doc=view.doc;
     if(doc.state==='login'||doc.address&&doc.address.toLowerCase()!==room.address)return cancel();
     if(!doc.address||doc.state!==want)return;
     if(want==='list'?!inboxHead(doc):!doc.message?.text.trim())return;
     // A partial inbox can lack the row, and text can precede its date.
     // Keep the same reader alive without replaying input. Only background
     // pickup can skip a slow item and move on before the original deadline.
     const ready=target.want==='list'?subjectTarget(view,target.row,target.intent):verifiedBody(target.list,view,target.row);
     if(!settled&&!ready){
      if(target.intent==='open')return;
      grace??=setTimeout(()=>{settled=true;lastStamp='';wake();},950);
      grace.unref();return;
     }
     cleanup();resolve(view);
    }catch{cancel();}
   },Math.min(want==='list'?100:200,due-Date.now()));
   pending.unref();
  }
  if(signal.aborted)return cancel();
  signal.addEventListener('abort',cancel,{once:true});
  wake();
 });
}

function unchanged(page:DailyChromeSource,view:View){
 if(page.closed||page.state.error||page.state.documentId!==view.snapshot.documentId||
    page.state.url!==view.snapshot.url||page.capture.version!==view.version)throw unavailable;
 return page.capture.revision===view.snapshot.revision;
}

function verifiedBody(list:View,view:View,row:WebmailRow){
 const result=view.doc.message!;
 const body=verifiedLetter(list.doc.rows,row,result);
 if(body&&(body.date||body.key===result.key)&&body.text.length<100_000)return body;
}

async function present(page:DailyChromeSource,room:Room,view:View,body:WebmailBody,current:()=>boolean){
 // A single mail can publish multiple toolbar or image updates while
 // its links are being verified. Only re-project the same verified body.
 // Never navigate or dispatch another click, even on a busy document.
 for(let attempt=0;attempt<3;attempt++){
  if(!current()||!unchanged(page,view))return;
  const message=await preparedWebmailBody(page,view.snapshot,room.provider,body);
  if(unchanged(page,view))return {message,view};
  if(attempt===2||!current())return;
  const fresh=inboxView(page,room.provider,false);
  if(!fresh||fresh.doc.address?.toLowerCase()!==room.address)throw unavailable;
  if(fresh.doc.state!=='message'||!isDeepStrictEqual(fresh.doc.message,view.doc.message))return;
  view=fresh;
 }
}

function upgrade(old:WebmailBody,message:WebmailBody){
 if(!message.rich||hasWebmailLayout(old.rich)||old.text!==message.text||
    old.subject!==message.subject||old.from!==message.from||old.date!==message.date||
    old.attachments.some(name=>!message.attachments.includes(name)))return false;
 if(!old.rich)return true;
 if(!hasWebmailLayout(message.rich))return false;
 function resources(parts:WebmailPart[],found=new Set<string>()){
  for(const part of parts){
   if(typeof part==='string')continue;
   if(part.kind==='image'){if(part.data)found.add(part.data);}
   else{
    if(part.kind==='link')found.add(part.href);
    resources(part.children,found);
   }
  }
  return found;
 }
 const next=resources(message.rich);
 return [...resources(old.rich)].every(value=>next.has(value));
}

// Only a foreground selection may open an unread message. Always verify
// the original SQL selection, never substitute an adjacent or newer row.
export async function openWebmailLetter(mail:Mail,host:DailyChromeHost,room:Room,url:string,
 requested:WebmailRow,authorize:()=>void,signal:AbortSignal):Promise<WebmailBody>{
 const {provider,id,address}=room,owner='web-inbox-open:'+provider;
 const current=()=>{
  signal.throwIfAborted();
  authorize();
  const row=mail.webArchive.summary(id,requested.key);
  if(!row||!sameLetter(requested,row)||isMailGroup(row)||!row.key.startsWith(provider+'-')||
     !row.from||!row.subject||!row.date||
     !mail.webArchive.list().some(r=>r.id===id&&r.provider===provider&&r.address===address))throw unavailable;
  return row;
 };
 const existing=()=>{
  try{return mail.webArchive.message(id,requested.key);}
  catch(e){if(!(e instanceof MailError)||e.status!==404)throw e;}
 };
 const row=current(),cached=existing();
 if(cached)return cached;
 const guard=()=>{
  current();
  if(!host.state.connected||host.state.capabilities?.feedbackProtocol!==1)throw unavailable;
 };
 const page=await host.open(owner,url,undefined,inboxViewport(provider),guard);
 try{
  for(const old of host.list(owner))if(old!==page)await host.close(owner,old.id);
  const list=await waitFor(page,room,signal,{want:'list',row,intent:'open'});
  guard();
  const nodeId=subjectTarget(list,row,'open');
  if(!nodeId)throw unavailable;
  const ready=existing();
  if(ready)return ready;
  await new DailyChromeCapture(page).apply({kind:'click',nodeId},randomUUID(),1,()=>{
   guard();
   if(!unchanged(page,list))throw unavailable;
  });
  const view=await waitFor(page,room,signal,{want:'message',list,row,intent:'open'});
  const body=verifiedBody(list,view,row);
  if(!body)throw unavailable;
  const result=await present(page,room,view,body,()=>{guard();return true;});
  guard();
  if(!result||!unchanged(page,result.view))throw unavailable;
  const saved=existing();
  if(saved)return saved;
  const value=preparedWebArchiveSchema.parse({provider,address,folder:list.doc.folder,rows:[current()],message:result.message});
  mail.webArchive.save(value);
  mail.mailboxChanged();
  return result.message;
 }finally{
  if(!page.closed)await host.close(owner,page.id);
 }
}

export function webInboxReader(mail:Mail,host:DailyChromeHost,provider:WebmailProvider,url:string,paused:()=>boolean){
 const owner='web-inbox-reader:'+provider;
 const tried=new Map<string,{row:WebmailRow;until:number;cached?:true}>();
 let working:Promise<void>|undefined,controller:AbortController|undefined;
 let nextTry=0;
 // Only counters leave the reader. No account, message IDs or error payloads.
 const empty=()=>({rows:0,confirmedRead:0,eligible:0,attempted:0,saved:0,noTarget:0,rejected:0,changed:0,timeouts:0,errors:0});
 let stats=empty();
 async function readPage(room:Room,candidates:WebmailRow[],current:(row:WebmailRow)=>boolean,signal:AbortSignal){
  const guard=()=>{
   if(signal.aborted||paused()||!host.state.connected||host.state.capabilities?.feedbackProtocol!==1||
      !mail.webArchive.list().some(r=>r.id===room.id&&r.address===room.address&&r.provider===provider))throw unavailable;
  };
  const page=await host.open(owner,url,undefined,inboxViewport(provider),guard);
  const lease=randomUUID();
  const capture=new DailyChromeCapture(page);
  const initial=candidates.length;
  let seq=0,returnToList:'back'|'navigate'|undefined;
  try{
   while(candidates.length){
    guard();
    const row=candidates[0];
    const original=mail.webArchive.summary(room.id,row.key);
    if(!original||original.unread||!sameGmailExcerpt(original,row)||!current(row)){stats.changed++;candidates.shift();continue;}
    const stillSelected=()=>{
     const stored=mail.webArchive.summary(room.id,row.key);
     return !!stored&&!stored.unread&&sameLetter(stored,original)&&current(row);
    };
    if(returnToList){
     // QQ split view can open its reader without a history entry. Only
     // ever navigate the disposable tab to the fixed provider inbox.
     await page.command(returnToList==='back'?{kind:'back'}:{kind:'navigate',url},{beforeDispatch:guard});
     returnToList=undefined;
    }
    const list=await waitFor(page,room,signal,{want:'list',row,intent:'prefetch'});
    guard();
    // Consume before feedback. Even if dispatch loses its response, a
    // replacement page must only consider the remaining candidates.
    candidates.shift();
    const nodeId=subjectTarget(list,row,'prefetch');
    if(!nodeId){stats.noTarget++;tried.set(row.key,{row,until:Date.now()+30_000});continue;}
    if(!stillSelected()){stats.changed++;continue;}
    tried.set(row.key,{row,until:Date.now()+300_000});
    stats.attempted++;
    await capture.apply({kind:'click',nodeId},lease,++seq,()=>{
     guard();
     if(!unchanged(page,list)||!stillSelected())throw unavailable;
    });
    const view=await waitFor(page,room,signal,{want:'message',list,row,intent:'prefetch'});
    returnToList=view.snapshot.url===list.snapshot.url?'navigate':'back';
    const body=verifiedBody(list,view,row);
    if(!body){stats.rejected++;continue;}
    const result=await present(page,room,view,body,()=>{guard();return stillSelected();});
    guard();
    if(!result||!unchanged(page,result.view)||!current(row)){stats.changed++;continue;}
    const {message}=result;
    const stored=mail.webArchive.summary(room.id,row.key);
    if(!stored||stored.unread||!sameLetter(stored,original)){stats.changed++;continue;}
    const index=mail.webArchive.read(room.id);
    if(index.saved.includes(row.key)){
     // An upgrade must preserve both the letter and previously saved resources.
     const old=mail.webArchive.message(room.id,row.key);
     if(!upgrade(old,message)){stats.rejected++;continue;}
    }
    mail.webArchive.save(preparedWebArchiveSchema.parse({provider,address:room.address,folder:list.doc.folder,rows:[stored],message}));
    if(hasWebmailLayout(message.rich))tried.set(row.key,{row,until:Date.now()+3_600_000,cached:true});
    stats.saved++;
    mail.mailboxChanged();
   }
  }catch(error){
   // Loss of authorization/identity or a fresh page that cannot even
   // present a verified inbox is not an individual message failure.
   if(error===unavailable||initial===candidates.length)throw error;
   if(error===timeoutError)stats.timeouts++;else stats.errors++;
  }finally{
   if(!page.closed)await host.close(owner,page.id);
  }
 }
 async function stop(){
  controller?.abort();
  await working;
  tried.clear();nextTry=0;stats=empty();
  if(host.state.connected)for(const p of host.list(owner))await host.close(owner,p.id);
 }
 function prepare(room:Room,doc:WebmailDocument,current:(row:WebmailRow)=>boolean){
  const rows=doc.rows.slice(0,20);
  const confirmed=rows.filter(row=>!row.unread&&doc.confirmedRead?.has(row.key));
  const eligible=confirmed.filter(row=>row.date&&row.subject&&row.from&&doc.targets.has(row.key));
  stats.rows=rows.length;stats.confirmedRead=confirmed.length;stats.eligible=eligible.length;
  if(working||nextTry>Date.now())return;
  const index=mail.webArchive.read(room.id);
  const fresh:WebmailRow[]=[],legacy:WebmailRow[]=[];
  for(const key of tried.keys())if(!doc.rows.some(r=>r.key===key))tried.delete(key);
  for(const row of eligible){
   const prior=tried.get(row.key),saved=index.saved.includes(row.key);
   // Eviction or a changed summary can remove a previously complete body.
   // Only an actual failed attempt may defer a missing body.
   if(prior&&(!prior.cached||saved)&&sameLetter(row,prior.row)&&prior.until>Date.now())continue;
   if(!saved)fresh.push(row);
   else if(!hasWebmailLayout(mail.webArchive.message(room.id,row.key).rich))legacy.push(row);
   else tried.set(row.key,{row,until:Date.now()+3_600_000,cached:true});
  }
  if(!fresh.length&&!legacy.length)return;
  const candidates=[...fresh,...legacy];
  controller=new AbortController();
  const {signal}=controller;
  working=(async()=>{
   while(candidates.length)await readPage(room,candidates,current,signal);
  })()
   .catch(error=>{
    if(error===timeoutError)stats.timeouts++;
    else if(error===unavailable)stats.changed++;
    else stats.errors++;
    nextTry=Date.now()+30_000;
   })
   .finally(()=>{controller=undefined;working=undefined;});
 }
 return {prepare,stop,diagnostics:()=>({...stats})};
}
