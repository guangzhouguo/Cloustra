import {closeTestApp} from './close-app';
import {privateTemp as mkdtempSync} from './private-temp';
import {createServer,request as httpRequest} from 'node:http';
import {rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {createApp} from '../../src/server/app';import {Store} from '../../src/server/store';import {WorkspaceStore} from '../../src/server/agent-workspace';import {CodexAdapter} from '../../src/server/adapters/codex';import {CredentialVaultService} from '../../src/server/credential-vault/service';import {HostScreenService} from '../../src/server/host-screen/service';import {PublicAccess,publicSessionCookie} from '../../src/server/public-access';import {createPublicServer} from '../../src/server/public-routes';
export function jsonRequest(url:string,method='GET',headers:Record<string,string>={},body?:unknown):Promise<{status:number;value:any}>{return new Promise((resolve,reject)=>{const req=httpRequest(url,{method,headers},res=>{let text='';res.on('data',d=>text+=d);res.on('end',()=>{try{resolve({status:res.statusCode!,value:text?JSON.parse(text):null});}catch{reject(Error('Response was not JSON'));}});});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});}
export async function controlHttpFixture(claimed=true){
 const root=mkdtempSync(join(tmpdir(),'control-http-')),store=new Store(join(root,'state.sqlite')),workspace=new WorkspaceStore(join(root,'workspace.sqlite')),records=new Map<string,any>();let calls=0;
 const project=workspace.createProjectDraft(randomUUID(),'Fixture project',[root]);workspace.publishProject(project.id);const session=workspace.createSessionDraft(randomUUID(),project.id,'Fixture session',root);workspace.publishSession(session.id);
 const native={list:async()=>[...records.values()].map(({password,...r})=>r),put:async(r:any)=>{records.set(r.id,r);},remove:async(id:string)=>{records.delete(id);},setEnabled:async(id:string,enabled:boolean)=>{records.get(id).agentEnabled=enabled;},ssh:async()=>{calls++;return {ok:true,exitCode:0,stdout:'fixture result',stderr:'',truncated:false,uncertain:false};},api:async()=>{calls++;return {ok:true,status:200,body:'[{"title":"Fixture issue"}]'};}};
 const hostScreen=new HostScreenService({native:{inspect:async()=>({state:'unlocked',user:'fixture',accessibility:true,canLock:true,canUnlock:false,detail:'fixture',quickUnlockConfigured:false}),run:async()=>{throw Error('unused');}}});
 const binding={accountId:randomUUID(),brainId:randomUUID()};
 let primary=true;
 const requireKeeper=async()=>{if(!primary)throw Object.assign(Error('Not the head'),{status:403});return JSON.stringify([binding.accountId,binding.brainId]);};
 const vault=new CredentialVaultService({requireKeeper,native,hostScreen,dataDir:root}),access=new PublicAccess({dataDir:root,origin:'https://fixture.invalid'});
 const app=createApp({store,workspace,credentialVault:vault,hostScreen,publicAccess:access,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app),remote=createPublicServer(app);for(const s of [server,remote])await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
 const localBase='http://127.0.0.1:'+(server.address() as any).port,remoteBase='http://127.0.0.1:'+(remote.address() as any).port;
 const terminal=(name:string,accountId=binding.accountId)=>{const grant={accountId,sessionId:randomUUID(),deviceName:name},paired=access.accountGrant(grant);return {id:paired.session.id,grant,headers:{Host:'fixture.invalid',Origin:'https://fixture.invalid',Cookie:publicSessionCookie(paired.token).split(';')[0],'Content-Type':'application/json','X-Butler-Token':paired.session.csrfToken}};};
 const localHeaders={'Content-Type':'application/json','X-Butler-Token':'fixture-token'};
 if(claimed){
  const {value:{keeperDigest}}=await jsonRequest(localBase+'/api/credentials');
  const result=await jsonRequest(localBase+'/api/credentials/claim','POST',localHeaders,{keeperDigest});
  if(result.status!==200)throw Error('Fixture keeper claim failed');
 }
 return {binding,setPrimary:(value:boolean)=>{primary=value;},root,records,vault,access,workspace,project,session,localBase,remoteBase,terminal,localHeaders,calls:()=>calls,async close(){for(const s of [server,remote]){s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()));}await closeTestApp(app);vault.close();workspace.close();store.close();rmSync(root,{recursive:true,force:true});}};
}
