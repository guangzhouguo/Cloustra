import {expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {UwDocuments} from '../src/server/uw/documents';
import {dispatchSearchAction} from '../src/server/file-search-host';
import {isAllowedPublicRequest} from '../src/server/public-policy';

vi.mock('../src/server/file-search-host',async original=>({
 ...await original<typeof import('../src/server/file-search-host')>(),
 dispatchSearchAction:vi.fn(async()=>{})
}));

it('reveals a local session attachment only after authorization and regular-file checks',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloustra-reveal-')),store=new Store(join(root,'test.sqlite'));
 const app=createApp({store,uwDocuments:new UwDocuments({directory:join(root,'docs')}),adapter:new CodexAdapter({codexHome:join(root,'empty')}),
  projectRoot:root,dataDir:root,credentialConfigured:false,token:'local-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);
 try{
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const route='/api/host/files/reveal',url='http://127.0.0.1:'+(server.address() as {port:number}).port+route;
  const post=async(path:string,token='local-token')=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':token},body:JSON.stringify({path})});
  const file=join(root,'配置 file.yaml');await writeFile(file,'test');
  expect(isAllowedPublicRequest('POST',route)).toBe(false);
  expect((await post(file,'wrong')).status).toBe(403);
  for(const bad of ['relative',root,join(root,'missing'),root+'/../'+file])expect((await post(bad)).status).toBeGreaterThanOrEqual(400);
  expect(dispatchSearchAction).not.toHaveBeenCalled();
  expect((await post(file)).status).toBe(200);
  expect(dispatchSearchAction).toHaveBeenCalledWith('reveal',await realpath(file),expect.any(AbortSignal));
 }finally{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  store.close();await rm(root,{recursive:true,force:true});
 }
});
