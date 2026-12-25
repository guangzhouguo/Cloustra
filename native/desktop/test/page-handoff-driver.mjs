import {hasUnsavedInput} from '../page-handoff/input-state.mjs';
import {registerFixtureEditing,editFrame} from './fixture-edit.mjs';
import {app,BrowserWindow} from 'electron';import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {BrowserTabs} from '../tabs.mjs';import {createWebsiteSession,websiteRequestMethod} from '../engine.mjs';import {PageEndpoint} from '../page-handoff/endpoint.mjs';import {PageClient} from '../page-handoff/client.mjs';
process.on('uncaughtException',error=>{console.error(error.stack);app.exit(1);});
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));app.setPath('userData',config.profile);app.on('window-all-closed',()=>{});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn)=>{for(let i=0;i<200;i++){const v=await fn();if(v)return v;await delay(50);}throw Error('fixture condition timed out');};
const dom=wc=>new Promise(resolve=>wc.once('dom-ready',resolve));
let a,b,ca,cb,wa,wb;
async function main(){try{
 console.log('phase: ready');await app.whenReady();console.log('phase: windows');wa=new BrowserWindow({show:true});wb=new BrowserWindow({show:false});const ac={mode:'local',session:await createWebsiteSession('persist:handoff-host')},bc={mode:'local',session:await createWebsiteSession('persist:handoff-air')};
 registerFixtureEditing(ac.session);registerFixtureEditing(bc.session);
 a=new BrowserTabs({window:wa,defaultContext:ac,onChange:()=>ca?.changed()});b=new BrowserTabs({window:wb,defaultContext:bc,onChange:()=>cb?.changed()});
 const source=a.add(config.origin+'page/a');a.select(source.id);await dom(source.view.webContents);
 const timings={before:[],after:[]};async function measure(list){for(let i=0;i<5;i++){const ready=dom(source.view.webContents),start=performance.now();void source.view.webContents.loadURL(config.origin+'page/a?sample='+i).catch(()=>{});await ready;list.push(performance.now()-start);}}
 console.log('phase: baseline');await measure(timings.before);console.log('phase: clients');
 const ea=new PageEndpoint({tabs:a,context:ac,method:websiteRequestMethod}),eb=new PageEndpoint({tabs:b,context:bc,method:websiteRequestMethod});
 for(const [name,endpoint] of [['host',ea],['air',eb]]){const handle=endpoint.handle.bind(endpoint);endpoint.handle=async c=>{console.log('command:',name,c.kind);try{const r=await handle(c);console.log('reply:',name,c.kind);return r;}catch(e){console.log('error:',name,c.kind,e.message);throw e;}};}
 ca=new PageClient({endpoint:ea,connection:async()=>({url:config.socket,headers:{'X-Fixture-Host':'1'}}),name:'Mini',clientId:randomUUID()});cb=new PageClient({endpoint:eb,connection:async()=>({url:config.socket,headers:{}}),name:'Air',clientId:randomUUID()});
 await ca.list();await cb.list();console.log('phase: after');await measure(timings.after);console.log('phase: slow');
 let ready=dom(source.view.webContents);void source.view.webContents.loadURL(config.origin+'page/slow').catch(()=>{});await ready;await until(async()=>(await cb.list()).pages.find(p=>p.group==='host'&&p.title==='slow'));
 await until(()=>!source.view.webContents.isLoading());let logical=(await cb.list()).pages.find(p=>p.group==='host').id,start=performance.now();console.log('phase: take');const taken=await cb.take(logical);assert.equal(taken.state,'committed');const handoffMs=performance.now()-start;assert(handoffMs<2500,'handoff must not wait for 4-second image');assert(!a.items.some(t=>t.id===source.id));assert.equal(b.current().view.webContents.getURL(),config.origin+'page/slow');assert(b.current().view.webContents.navigationHistory.canGoBack());
 console.log('phase: reverse');await until(()=>!b.current().view.webContents.isLoading());await delay(400);const back=await ca.take(logical);assert.equal(back.state,'committed');assert.equal(b.items.length,0);assert.equal(a.current().view.webContents.getURL(),config.origin+'page/slow');
 console.log('phase: initialized form');const original=a.current(),wc=original.view.webContents;
 await wc.executeJavaScript("document.querySelector('input').value='site initialized search';const editor=document.createElement('div');editor.id='initialized-editor';editor.contentEditable='true';editor.textContent='Site supplied content';document.body.append(editor);const initial=document.createElement('form');initial.id='initialized-form';initial.innerHTML='<input type=checkbox><select><option>A</option><option>B</option></select><textarea></textarea>';document.body.append(initial);initial.querySelector('input').checked=true;initial.querySelector('select').selectedIndex=1;initial.querySelector('textarea').value='Loaded by the site';void 0");
 assert.deepEqual(await wc.executeJavaScript("[typeof require,typeof process,typeof ipcRenderer,typeof __cloustraReadEdits]"),['undefined','undefined','undefined','undefined']);const prefs=wc.getLastWebPreferences();assert.equal(prefs.sandbox,true);assert.equal(prefs.nodeIntegration,false);assert.equal(prefs.contextIsolation,true);
 const revision=ea.snapshot().find(p=>p.id===original.id).revision;
 await ea.handle({kind:'export',id:original.id,revision,transferId:'initialized-form'});
 await ea.handle({kind:'cancel-export',transferId:'initialized-form'});
 await wc.executeJavaScript("document.querySelector('#initialized-editor').focus()");await wc.insertText(' edited');assert.equal(await hasUnsavedInput(wc),true);
 await wc.executeJavaScript("document.querySelector('#initialized-editor').remove();document.querySelector('#initialized-form').remove();document.querySelector('input').value=''");assert.equal(await hasUnsavedInput(wc),false);
 async function takeKeepingDraft(){
  const prior=logical;
  const result=await cb.take(prior);
  assert.equal(result.state,'committed');
  assert(a.items.includes(original));
  assert.equal(b.items.length,1);
  const receiver=b.current().view.webContents;
  assert.equal(receiver.getURL(),wc.getURL());
  await until(async()=>await receiver.executeJavaScript("!!document.querySelector('input')"));
  assert.equal(await receiver.executeJavaScript("document.querySelector('input').value"),'');
  const rows=(await ca.list()).pages;
  assert(rows.some(p=>p.id===prior&&p.group==='other'));
  logical=rows.find(p=>p.localId===original.id).id;
  assert.notEqual(logical,prior);
  b.close(result.id);
  await until(async()=>!(await ca.list()).pages.some(p=>p.id===prior));
 }
 console.log('phase: dirty');await wc.executeJavaScript("document.querySelector('input').focus()");await wc.insertText("unsaved");await delay(400);await takeKeepingDraft();assert.equal(await wc.executeJavaScript("document.querySelector('input').value"),"unsaved");
 await wc.executeJavaScript("document.querySelector('input').value='';const h=document.createElement('div');h.id='shadow-fixture';document.body.append(h);h.attachShadow({mode:'open'}).innerHTML='<input>';h.shadowRoot.querySelector('input').focus();void 0");await wc.insertText("shadow draft");await takeKeepingDraft();await wc.executeJavaScript("document.querySelector('#shadow-fixture').remove()");
 await wc.executeJavaScript("const f=document.createElement('iframe');f.src="+JSON.stringify(config.origin.replace('127.0.0.1','localhost')+'page/frame')+";document.body.append(f);void 0");await until(()=>!wc.isLoading());await delay(100);const frame=await until(()=>wc.mainFrame.framesInSubtree.find(f=>f.url.includes('/page/frame')));await until(async()=>await frame.executeJavaScript("document.readyState")==='complete');assert.equal(await hasUnsavedInput(wc),false);assert.deepEqual(await frame.executeJavaScript("[typeof require,typeof process,typeof ipcRenderer,typeof __cloustraReadEdits]"),['undefined','undefined','undefined','undefined']);await editFrame(wc,frame,'frame draft');await takeKeepingDraft();assert(a.items.includes(original));await wc.executeJavaScript("document.querySelector('iframe').remove()");
 console.log('phase: initial blank frame');await wc.executeJavaScript("const blank=document.createElement('iframe');document.body.append(blank);blank.contentDocument.body.innerHTML='<input value=initial>';void 0");await delay(50);assert.equal(await hasUnsavedInput(wc),false);await wc.executeJavaScript("document.querySelector('iframe').contentDocument.querySelector('input').focus()",true);await wc.insertText(' draft');assert.equal(await hasUnsavedInput(wc),true);await wc.executeJavaScript("document.querySelector('iframe').remove()");assert.equal(await hasUnsavedInput(wc),false);
 console.log('phase: unload');await wc.executeJavaScript("document.querySelector('input').value='';window.onbeforeunload=()=>false;void 0");await takeKeepingDraft();assert(a.items.includes(original));assert.equal(b.items.length,0);
 await wc.executeJavaScript('window.onbeforeunload=null');await cb.take(logical);assert.equal(a.items.length,0);
 console.log('phase: slow parser');const parser=b.current().view.webContents,parserReady=dom(parser);void parser.loadURL(config.origin+'page/parser-slow').catch(()=>{});await parserReady;await delay(400);const parserId=(await ca.list()).pages.find(p=>p.title==='parser-slow').id,parserStart=performance.now();await ca.take(parserId);const parserHandoffMs=performance.now()-parserStart;assert(parserHandoffMs<2500,'handoff must not wait for a parser-blocking third-party script');assert.equal(a.current().view.webContents.getURL(),config.origin+'page/parser-slow');assert.equal(a.current().view.webContents.isLoading(),true,'native page keeps loading after takeover');assert.equal(b.items.length,0);
 console.log(JSON.stringify({passed:true,handoffMs:Math.round(handoffMs),parserHandoffMs:Math.round(parserHandoffMs),timings}));
}catch(error){console.error(error.stack);process.exitCode=1;}finally{ca?.close();cb?.close();a?.destroy();b?.destroy();wa?.destroy();wb?.destroy();app.exit(process.exitCode??0);}

}
void main().catch(error=>{console.error(error.stack);app.exit(1);});
