import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,it,expect} from 'vitest';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {matchRemoteCall} from '../src/shared/remote/registry';
import type {CodexSessionSettingsView,CodexSessionSettingsUpdate} from '../src/shared/codex-settings';
const thread='11111111-1111-4111-8111-111111111111';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
it('routes settings to the exact session and rejects unauthorized and unrelated configuration fields',async()=>{
  const root=mkdtempSync(join(tmpdir(),'butler-settings-http-')),store=new Store(join(root,'state.sqlite'));
  const effects:unknown[]=[];
  const snapshot:CodexSessionSettingsView={gptMode:'gptwork',threadId:thread,model:'native-model',reasoningEffort:'high',models:[],revision:'a'.repeat(64),canEdit:true};
  const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture-token',
    gptDesktopMode:{read:async()=>({scope:'desktop',mode:'work',revision:'d'.repeat(64),canEdit:true}),update:async body=>{effects.push(body);return {status:'updated',view:{scope:'desktop',mode:'codex',revision:'e'.repeat(64),canEdit:true}};}},
    codexSettings:{list:async id=>({...snapshot,threadId:id}),update:async(id:string,body:CodexSessionSettingsUpdate)=>{effects.push({id,body});return {threadId:id,status:'updated',settings:{...snapshot,threadId:id,model:body.model??snapshot.model}};}},
    runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
  const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();store.close();rmSync(root,{recursive:true,force:true});});
  const path=`/api/apps/codex/sessions/${thread}/settings`,base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  expect(await (await fetch(base+path)).json()).toEqual(snapshot);
  const direct=await app.locals.executeRemote(matchRemoteCall('GET',path),{accessMode:'local',csrfToken:'fixture-token',signal:new AbortController().signal,assertAuthorized(){}});expect(direct).toMatchObject({kind:'json',status:200,body:snapshot});
  const post=(body:unknown,auth=true)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...auth?{'X-Butler-Token':'fixture-token'}:{}},body:JSON.stringify(body)});
  const body={model:'next-native-model',revision:snapshot.revision};
  expect((await post(body,false)).status).toBe(403);
  for(const value of [{...body,gptMode:'codex'},{...body,sandboxPolicy:'danger-full-access'},{...body,collaborationMode:'plan'},{model:'any'}, {revision:snapshot.revision},{...body,effort:''}])expect((await post(value)).status).toBe(400);
  expect(effects).toEqual([]);expect((await post(body)).status).toBe(200);expect(effects).toEqual([{id:thread,body}]);
  const permissionBody={revision:snapshot.revision,permissionMode:'full-access'};
  expect((await post(permissionBody,false)).status).toBe(403);
  for(const bad of [{...permissionBody,permissionMode:'anything'},{...permissionBody,approvalPolicy:'never'},{...permissionBody,permissions:':danger-full-access'}])expect((await post(bad)).status).toBe(400);
  expect((await post(permissionBody)).status).toBe(200);
  expect(effects.at(-1)).toEqual({id:thread,body:permissionBody});
  const permissionCall=matchRemoteCall('POST',path,permissionBody);
  expect(permissionCall?.body).toEqual(permissionBody);
  expect((await fetch(base+path.replace(thread,'wrong-id'))).status).toBe(400);
  const modePath='/api/apps/codex/desktop-mode';
  expect(await (await fetch(base+modePath)).json()).toMatchObject({scope:'desktop',mode:'work'});
  const modePost=(body:unknown,auth=true)=>fetch(base+modePath,{method:'POST',headers:{'Content-Type':'application/json',...auth?{'X-Butler-Token':'fixture-token'}:{}},body:JSON.stringify(body)});
  const modeBody={mode:'codex',revision:'d'.repeat(64)};
  expect((await modePost(modeBody,false)).status).toBe(403);
  for(const bad of [{...modeBody,url:'codex://evil'},{...modeBody,mode:'chat'},{...modeBody,threadId:thread}])expect((await modePost(bad)).status).toBe(400);
  expect((await modePost(modeBody)).status).toBe(200);
  expect(isAllowedPublicRequest('GET',modePath)).toBe(true);expect(isAllowedPublicRequest('POST',modePath)).toBe(true);
  expect(isAllowedPublicRequest('POST',modePath+'/launch')).toBe(false);

  expect(isAllowedPublicRequest('GET',path)).toBe(true);expect(isAllowedPublicRequest('POST',path)).toBe(true);
  expect(isAllowedPublicRequest('POST',path+'/arbitrary')).toBe(false);
});
