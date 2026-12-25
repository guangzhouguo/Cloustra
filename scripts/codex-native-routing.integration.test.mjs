import {it,expect,vi} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,rm,readFile,writeFile,unlink,access} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import WebSocket from 'ws';
import {nativeProxyServer} from './codex-native-proxy.mjs';
import {CodexSessionSettingsService} from '../src/server/codex-settings.ts';
import {desktopQuitHandler,openNativeDesktopPresence} from '../native/desktop/host.mjs';

it.runIf(process.env.CLOUSTRA_BRAIN_AGENT_INTEGRATION==='1').each([[false,false,false,false],[true,false,false,false],[false,true,false,false],[true,true,false,false],[false,true,true,false],[false,true,true,true]])('preserves the original native thread, backend first=%s, named profile=%s, owner restore=%s, hot personal=%s',async(backendFirst,namedProfile,ownerRestore,hotPersonal)=>{
 const selector=namedProfile?{permissions:':workspace'}:{sandbox:'workspace-write'};
 const root=await mkdtemp(join(tmpdir(),'cloustra-native-routing-')),home=join(root,'home');await mkdir(home);
 const seen=[],paths=[],history='Original history '+randomUUID();let source,profileParent=':read-only';
 let fixtureError, rejectSharedRequests=false,holdConcurrent,concurrentEntered;
 const model=createServer(async(req,res)=>{try{
  if(req.method!=='POST'){res.writeHead(426);res.end();return;}
  const chunks=[];for await(const chunk of req)chunks.push(chunk);let bytes=Buffer.concat(chunks);if(req.headers['content-encoding']==='zstd')bytes=(await import('node:zlib')).zstdDecompressSync(bytes);const body=JSON.parse(bytes);if(!Array.isArray(body.input)){res.writeHead(404);res.end();return;}const isTask=Array.isArray(body.tools);if(isTask){seen.push(body);paths.push(req.url);}
  if(holdConcurrent&&JSON.stringify(body.input).includes('hold-concurrent-fixture')){concurrentEntered();await holdConcurrent;}
  if(rejectSharedRequests&&req.url==='/'+ 'a'.repeat(43)+'/v1/responses'){
   res.writeHead(409,{'Content-Type':'application/json'});
   res.end(JSON.stringify({error:{message:'Fixture shared source unavailable'}}));
   return;
  }
  let item={id:'msg_'+randomUUID(),type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'original route ok',annotations:[]}]};
  if(isTask&&seen.length===2){const flatten=(tools,prefix='')=>tools.flatMap(t=>t.type==='namespace'?flatten(t.tools,prefix+t.name+'.'):[{...t,wireName:prefix+t.name}]);const tool=flatten(body.tools??[]).find(t=>t.name==='exec_command');expect(tool).toBeDefined();item={id:'fc_file',type:'function_call',call_id:'local_file',name:tool.wireName,arguments:JSON.stringify({cmd:'printf original-device > local.txt',workdir:root,yield_time_ms:1000}),status:'completed'};}
  const response={id:'resp_'+randomUUID(),object:'response',model:'gpt-5.4',status:'completed',created_at:Math.floor(Date.now()/1000),output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2}};
  const events=[{type:'response.created',response:{...response,status:'in_progress',output:[]}},{type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',...(item.type==='message'?{content:[]}:{arguments:''})}},item.type==='message'?{type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:item.content[0].text}:{type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:item.arguments},{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response}];
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''));
 }catch(error){fixtureError=error;res.writeHead(500);res.end();}});model.on('upgrade',(_req,socket)=>socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));await new Promise(r=>model.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+model.address().port+'/'+ 'a'.repeat(43)+'/v1';
 const personal='http://127.0.0.1:'+model.address().port+'/personal/v1';
 const env={...process.env,CODEX_HOME:home};for(const key of Object.keys(env))if(/^(OPENAI_|CODEX_)/.test(key)&&key!=='CODEX_HOME')delete env[key];
 const makeClient=send=>{let seq=0;const pending=new Map(),events=[];return {events,receive(line){const m=JSON.parse(line);if(m.method){events.push(m);return;}const p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);if(m.error)p.reject(Object.assign(Error(m.error.message),{code:m.error.code,...m.error.code===-32090?{delivery:'not-sent',reason:m.error.data?.reason}:{}}));else p.resolve(m.result);}},request(method,params){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error('fixture timeout '+method)),15000);timer.unref();pending.set(id,{resolve,reject,timer});send(JSON.stringify({id,method,params}));});},notify(method){send(JSON.stringify({method}));}};};
 async function launch(){
  const reserved=createServer();await new Promise(r=>reserved.listen(0,'127.0.0.1',r));const port=reserved.address().port;await new Promise(r=>reserved.close(r));
  const endpoint='ws://127.0.0.1:'+port;
  const child=spawn(process.env.CLOUSTRA_CODEX_FIXTURE_EXECUTABLE,['app-server','--listen',endpoint,'-c','openai_base_url='+JSON.stringify(personal),'-c','cli_auth_credentials_store="file"','-c','sandbox_mode="danger-full-access"','-c','approval_policy="never"','-c','permissions.fixture.extends='+JSON.stringify(profileParent)],{env,stdio:['ignore','ignore','pipe']});child.stderr.resume();const exited=new Promise(r=>child.once('exit',r));
  let guiSocket;const readyBy=Date.now()+15000;while(Date.now()<readyBy&&child.exitCode===null){const ws=new WebSocket(endpoint);ws.on('error',()=>{});const ok=await new Promise(r=>{ws.once('open',()=>r(true));ws.once('error',()=>r(false));});if(ok){guiSocket=ws;break;}ws.terminate();await new Promise(r=>setTimeout(r,20));}if(!guiSocket){child.kill();throw Error('native fixture failed (exit '+child.exitCode+')');}
  let proxy;const gui=makeClient(line=>proxy.input(line));proxy=await nativeProxyServer({endpoint,directory:root,codexHome:home,gui:guiSocket,output:line=>gui.receive(line),onGuiClose:()=>{}});
  const socket=new WebSocket(proxy.endpoint);await new Promise((r,j)=>{socket.once('open',r);socket.once('error',j);});const backend=makeClient(line=>socket.send(line));socket.on('message',b=>backend.receive(b.toString()));
  for(const rpc of [gui,backend]){await rpc.request('initialize',{clientInfo:{name:'cloustra_fixture',version:'1'},capabilities:{experimentalApi:true,requestAttestation:false}});rpc.notify('initialized');}
  return {gui,backend,disconnectBackend:()=>new Promise(r=>{socket.once('close',r);socket.terminate();}),close:async()=>{socket.terminate();await proxy.close();child.kill();await exited;}};
 }
 const turn=async(rpc,id,text,expected='completed')=>{
  const count=rpc.events.length;
  const {turn}=await rpc.request('turn/start',{threadId:id,input:[{type:'text',text,text_elements:[]}]});
  await vi.waitFor(()=>{
   const done=rpc.events.slice(count).find(e=>e.method==='turn/completed'&&e.params.turn.id===turn.id);
   expect(done?.params.turn.status).toBe(expected);
  },{timeout:25000,interval:25});
 };
 try{
  source=await launch();await source.backend.request('account/login/start',{type:'apiKey',apiKey:'fixture-only'});
  const start={cwd:root,model:'gpt-5.4',modelProvider:'openai',approvalPolicy:'never',...selector};
  const original=ownerRestore?await source.gui.request('thread/start',hotPersonal?start:{...start,config:{openai_base_url:base}}):await source.backend.request('cloustra/inference/request',{method:'thread/start',baseUrl:base,params:start});
  const id=original.thread.id,auth=()=>readFile(join(home,'auth.json')).then(b=>createHash('sha256').update(b).digest('hex')),authBefore=await auth();
  await turn(ownerRestore?source.gui:source.backend,id,history);if(!hotPersonal)await source.close();
  // A legacy registered thread has no captured selectors until its GUI opens it.
  if(ownerRestore){const route=join(root,'native-inference-routes',createHash('sha256').update(id).digest('hex')+'.json');for(const path of [route,route+'.resume'])await expect(access(path)).rejects.toMatchObject({code:'ENOENT'});}
  if(namedProfile&&!backendFirst&&!ownerRestore)await unlink(join(root,'native-inference-routes',createHash('sha256').update(id).digest('hex')+'.json.resume'));
  if(!hotPersonal)source=await launch();
  // GUI wins first; backend restore arrives while loading is still in flight.
  const loadGui=()=>source.gui.request('thread/resume',{threadId:id,model:'gpt-5.4',excludeTurns:true,approvalPolicy:'never',...selector}),loadBackend=()=>source.backend.request('cloustra/inference/request',{method:'thread/resume',baseUrl:base,params:{threadId:id,excludeTurns:true}});
  if(ownerRestore){
   const restoredAutomatically=await loadBackend();
   if(hotPersonal)expect(paths).toEqual(['/personal/v1/responses']);
   for(const key of ['approvalPolicy','approvalsReviewer','sandbox','activePermissionProfile'])expect(restoredAutomatically[key]).toEqual(original[key]);
   expect(await source.backend.request('cloustra/inference/proof',{threadId:id,baseUrl:base})).toEqual({bound:true});
   if(hotPersonal){
    const cursor=source.gui.events.length;
    await turn(source.backend,id,'Continue in the open window');
    expect(paths.slice(1)).toEqual(Array(2).fill('/'+'a'.repeat(43)+'/v1/responses'));
    expect(source.gui.events.slice(cursor).some(e=>e.method==='turn/completed'&&e.params.threadId===id)).toBe(true);
    expect(JSON.stringify(seen.at(-1))).toContain(history);
    expect(await source.backend.request('cloustra/inference/restore-personal',{threadId:id,baseUrl:base})).toEqual({restored:true});
    // Ordinary messages individually fit the native input cap; their accumulated
    // context exceeds the old local transport limit while fitting the token window.
    const before=paths.length;
    for(let index=0;index<10;index++)await turn(source.gui,id,'fixture '+index+' '.repeat(900_000)+' end');
    expect(paths.slice(before)).toEqual(Array(10).fill('/personal/v1/responses'));
    expect(Buffer.byteLength(JSON.stringify(seen.at(-1)))).toBeGreaterThan(9_000_048);
    expect(paths.at(-1)).toBe('/personal/v1/responses');expect(await auth()).toBe(authBefore);
    // Two native threads use one routed endpoint while the first upstream is
    // still responding. Reading/completing the second must not release the first.
    const poolStart=()=>source.backend.request('cloustra/inference/request',{method:'thread/start',baseUrl:base,params:start});
    const [one,two]=await Promise.all([poolStart(),poolStart()]);
    let release;holdConcurrent=new Promise(resolve=>release=resolve);
    const entered=new Promise(resolve=>concurrentEntered=resolve);
    const first=turn(source.backend,one.thread.id,'hold-concurrent-fixture');
    try{
     await entered;
     await turn(source.backend,two.thread.id,'independent-concurrent-fixture');
     const held=await source.backend.request('thread/read',{threadId:one.thread.id,includeTurns:true});
     expect(held.thread.turns.at(-1).status).toBe('inProgress');
    }finally{release();await first;holdConcurrent=null;}
    expect(paths.slice(-2)).toEqual(Array(2).fill('/'+'a'.repeat(43)+'/v1/responses'));
    expect(await auth()).toBe(authBefore);
    return;
   }
   // The desktop acknowledges what it actually read, even before cold restore.
   const read=await source.gui.request('thread/read',{threadId:id,includeTurns:false});
   expect(typeof read.readState?.revision).toBe('string');
   const receipt=await source.gui.request('thread/readState/update',{threadId:id,expectedRevision:read.readState.revision,operation:{type:'read'}});
   expect(receipt.readState.firstUnread).toBeNull();
   expect(await source.backend.request('cloustra/inference/proof',{threadId:id,baseUrl:base})).toEqual({bound:true});
   const restored=await loadBackend();
   expect(restored.thread.id).toBe(id);expect(restored.activePermissionProfile).toEqual(original.activePermissionProfile);
   // The native window reads an existing thread before rejoining for its history.
   // Its startup defaults can be different from the live thread's saved settings.
   const snapshot=join(root,'native-inference-routes',createHash('sha256').update(id).digest('hex')+'.json.resume');
   const before=await readFile(snapshot,'utf8');
   const defaults={threadId:id,cwd:root,model:'gpt-6.1-sol',sandbox:'danger-full-access'};
   await source.gui.request('thread/read',{threadId:id,includeTurns:false});
   const historyView=await source.gui.request('thread/resume',defaults);
   expect(historyView.thread.id).toBe(id);
   expect(JSON.stringify(historyView.thread.turns)).toContain(history);
   for(const key of ['model','cwd','activePermissionProfile','approvalPolicy','sandbox'])expect(historyView[key]).toEqual(original[key]);
   expect(await readFile(snapshot,'utf8')).toBe(before);
   const page={...defaults,excludeTurns:true,initialTurnsPage:{limit:5}};
   const paged=await source.gui.request('thread/resume',page);
   expect(paged.thread.id).toBe(id);
   expect(JSON.stringify(paged)).toContain(history);
   expect(paged.activePermissionProfile).toEqual(original.activePermissionProfile);
   await expect(source.backend.request('thread/resume',page)).rejects.toThrow(/设置/);
   await expect(source.gui.request('thread/resume',{...page,path:join(root,'other-thread')})).rejects.toThrow();

   await expect(source.gui.request('thread/resume',{...page,modelProvider:'other'})).rejects.toThrow();
   // Opening the window can also be the first request after a native restart.
   await source.close(); source=await launch();
   const reopened=await source.gui.request('thread/resume',defaults);
   expect(reopened.model).toEqual(original.model);
   expect(reopened.activePermissionProfile).toEqual(original.activePermissionProfile);
   expect(JSON.stringify(reopened.thread.turns)).toContain(history);
  }
  const values=backendFirst?[await loadBackend(),await loadGui()]:await Promise.all([loadGui(),loadBackend()]);const [gui,backend]=backendFirst?values.reverse():values;
  expect(gui.thread.id).toBe(id);expect(backend.thread.id).toBe(id);for(const key of ['approvalPolicy','sandbox','activePermissionProfile','model','modelProvider','cwd']){expect(backend[key]).toEqual(gui[key]);expect(backend[key]).toEqual(original[key]);}
  if(namedProfile)expect(backend.activePermissionProfile.id).toBe(':workspace');
  expect(await source.backend.request('cloustra/inference/proof',{threadId:id,baseUrl:base})).toEqual({bound:true});
  await turn(source.gui,id,'Continue on the original device');expect(await readFile(join(root,'local.txt'),'utf8')).toBe('original-device');
  expect(JSON.stringify(seen[1])).toContain(history);expect(await auth()).toBe(authBefore);expect(seen.length).toBe(3);
  await source.gui.request('thread/unsubscribe',{threadId:id});await source.backend.request('thread/unsubscribe',{threadId:id});
  const reloaded=await source.gui.request('thread/resume',{threadId:id,excludeTurns:true});for(const key of ['model','sandbox','approvalPolicy'])expect(reloaded[key]).toEqual(original[key]);await turn(source.gui,id,'After reload');expect(seen.length).toBe(4);
  const fork=await source.gui.request('thread/fork',{threadId:id,model:'gpt-5.4',approvalPolicy:'never',sandbox:'workspace-write'});
  expect(fork.thread.id).not.toBe(id);expect(await source.backend.request('cloustra/inference/proof',{threadId:fork.thread.id,baseUrl:base})).toEqual({bound:true});
  await turn(source.gui,fork.thread.id,'Continue fork');expect(seen.length).toBe(5);expect(fixtureError).toBeUndefined();
  const windowAgain=await source.gui.request('thread/resume',{threadId:id,model:'gpt-6.1-sol',sandbox:'danger-full-access'});expect(windowAgain.sandbox).toEqual(original.sandbox);
  // The real GUI supplies an effective turn policy, which invalidates the
  // cold selector snapshot. A subsequent backend send still resumes this hot
  // native thread and must retain its actual permissions and inference route.
  const {turn:changedTurn}=await source.gui.request('turn/start',{threadId:id,input:[{type:'text',text:'Use current read-only permissions',text_elements:[]}],sandboxPolicy:{type:'readOnly'}});
  for(let i=0;i<400&&!source.gui.events.some(e=>e.method==='turn/completed'&&e.params.turn.id===changedTurn.id);i++)await new Promise(r=>setTimeout(r,25));
  expect(source.gui.events.find(e=>e.method==='turn/completed'&&e.params.turn.id===changedTurn.id)?.params.turn.status).toBe('completed');
  const hot=await source.backend.request('cloustra/inference/request',{method:'thread/resume',baseUrl:base,params:{threadId:id,excludeTurns:true}});
  expect(hot.thread.id).toBe(id);expect(hot.sandbox.type).toBe('readOnly');
  const eventsBefore=source.gui.events.length;
  await turn(source.backend,id,'Backend continuation of the original thread');expect(seen.length).toBe(7);
  if(ownerRestore){
   expect(source.gui.events.slice(eventsBefore).some(e=>e.method==='item/completed'&&e.params.threadId===id&&e.params.item?.type==='userMessage'&&JSON.stringify(e.params.item).includes('Backend continuation of the original thread'))).toBe(true);
   expect(source.gui.events.slice(eventsBefore).some(e=>e.method==='item/completed'&&e.params.threadId===id&&e.params.item?.type==='agentMessage')).toBe(true);
  }
  if(ownerRestore){
   await source.close();source=await launch();
   const afterRestart=await loadBackend();expect(afterRestart.sandbox).toEqual(hot.sandbox);
   expect(afterRestart.approvalPolicy).toEqual(hot.approvalPolicy);
   // Update permissions after the last turn of a personal thread. This produces
   // a newer native settings record with no corresponding turn or relay snapshot.
   const personal=await source.gui.request('thread/start',{...start,config:{openai_base_url:base}});
   const customId=personal.thread.id;
   await turn(source.gui,customId,'Personal conversation');
   const granular={granular:{sandbox_approval:true,rules:false,mcp_elicitations:true,request_permissions:false,skill_approval:false}};
   await source.gui.request('thread/settings/update',{threadId:customId,permissions:'fixture',approvalPolicy:granular,approvalsReviewer:'auto_review'});
   await source.close();source=await launch();
   const restoreCustom=(params={})=>source.backend.request('cloustra/inference/request',{method:'thread/resume',baseUrl:base,params:{threadId:customId,excludeTurns:true,...params}});
   const custom=await restoreCustom();
   expect(custom).toMatchObject({activePermissionProfile:{id:'fixture',extends:':read-only'},sandbox:{type:'readOnly',networkAccess:false},approvalPolicy:granular,approvalsReviewer:'auto_review'});
   await turn(source.backend,customId,'Continue under custom permissions');
   expect(JSON.stringify(seen.at(-1))).toContain('Personal conversation');
   await source.close();profileParent=':workspace';source=await launch();
   const requests=seen.length;
   await expect(restoreCustom()).rejects.toThrow(/权限设置/);
   expect((await source.backend.request('thread/loaded/list',{})).data).not.toContain(customId);
   expect(seen.length).toBe(requests);
   // The settings panel can already be subscribed when the native runtime needs confirmation.
   const bridge={onEvent:()=>()=>{},status:async()=>({canSend:true}),subscribeThread:async()=>{},
    request:(method,params,options)=>{options?.beforeSend?.();return method==='thread/resume'?restoreCustom(params):source.backend.request(method,params);}};
   const settings=new CodexSessionSettingsService({bridge,codexHome:home,assertThread:async selected=>expect(selected).toBe(customId),
    inferenceCatalog:async()=>({source:'owner-brain',connected:true,models:[]})});
   try{
    const before=await settings.list(customId);
    expect(before.permissions).toMatchObject({mode:null,canEdit:true});
    const updated=await settings.update(customId,{revision:before.revision,permissionMode:'read-only'});
    expect(updated).toMatchObject({status:'updated',settings:{permissions:{mode:'read-only',approvalPolicy:'on-request'}}});
   }finally{settings.close();}
   const manual=await restoreCustom();
   expect(manual).toMatchObject({activePermissionProfile:{id:':read-only'},sandbox:{type:'readOnly'},approvalPolicy:'on-request',approvalsReviewer:'user'});
   await loadBackend();
  }
  expect(await source.backend.request('cloustra/inference/proof',{threadId:id,baseUrl:base})).toEqual({bound:true});
  if(!namedProfile||backendFirst&&!ownerRestore){
   expect(paths.every(path=>path.startsWith('/'+'a'.repeat(43)+'/v1/'))).toBe(true);
   const route=join(root,'native-inference-routes',createHash('sha256').update(id).digest('hex')+'.json');
   if(backendFirst){
    const beforeFailure=paths.length;
    rejectSharedRequests=true;
    await turn(source.gui,id,'Fail on shared source before returning to local inference','failed');
    expect(paths.slice(beforeFailure)).toContain('/'+'a'.repeat(43)+'/v1/responses');
    const failedThread=await source.gui.request('thread/read',{threadId:id,includeTurns:false});
    const lastTurn=await source.gui.request('thread/turns/list',{threadId:id,limit:1,sortDirection:'desc',itemsView:'notLoaded'});
    const queued=await source.gui.request('thread/queue/list',{threadId:id,limit:1});
    expect({thread:failedThread.thread.status.type,turn:lastTurn.data[0]?.status,queued:queued.data.length}).toEqual({thread:'systemError',turn:'failed',queued:0});
   }
   if(namedProfile){
    // The office can keep this thread loaded while the original window has no subscription.
    await source.gui.request('thread/unsubscribe',{threadId:id});
    expect((await source.backend.request('thread/loaded/list',{})).data).toContain(id);
    expect(await source.backend.request('cloustra/inference/restore-personal',{threadId:id,baseUrl:base})).toEqual({restored:true});
   }else if(!backendFirst){
    await writeFile(route+'.restore-personal',await readFile(route),{mode:0o600});
   }else{
    const desktopState=join(root,'native-desktop-presence.json');
    const closeDesktop=await openNativeDesktopPresence(root);
    await writeFile(route+'.device',JSON.stringify({version:1,threadId:id,baseUrl:base,desktopState}),{mode:0o600});
    const quit=desktopQuitHandler(closeDesktop,()=>source.disconnectBackend());
    const preventDefault=vi.fn();
    await Promise.all([quit({preventDefault}),quit({preventDefault})]);
    expect(preventDefault).toHaveBeenCalledTimes(2);
   }
   const before=seen.length;
   await turn(source.gui,id,'Original endpoint after leaving the pool');
   expect(paths.slice(before)).toEqual(['/personal/v1/responses']);expect(JSON.stringify(seen.at(-1))).toContain(history);
   expect(await auth()).toBe(authBefore);await expect(access(route)).rejects.toMatchObject({code:'ENOENT'});
   await expect(access(route+'.device')).rejects.toMatchObject({code:'ENOENT'});
  }
 }finally{await source?.close();await new Promise(r=>model.close(r));await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:150});}
},45000);
