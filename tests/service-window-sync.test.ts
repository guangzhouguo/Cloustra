import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ServiceWindowSync,validServiceIdentity,type ServiceIdentity} from '../src/client/service-window-sync';
import {serviceIdentity} from '../src/server/service-identity';

const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const health=(instanceId=a,clientBuild:string|null=a):ServiceIdentity=>({app:'mac-butler',mode:'local',instanceId,clientBuild});
it('reloads a pristine window after a fast restart even without an observed disconnect',()=>{
  const reload=vi.fn(),sync=new ServiceWindowSync(a,reload);
  expect(sync.observe(health(),true)).toBe('current');
  expect(sync.observe(health(b),true)).toBe('update');
  sync.observe(health(b),true);expect(reload).toHaveBeenCalledOnce();
});
it('detects an already stale frontend on first contact and frontend-only publishing',()=>{
  const reload=vi.fn(),sync=new ServiceWindowSync(a,reload);
  sync.observe(health(a,b),true);expect(reload).toHaveBeenCalledOnce();
  const second=vi.fn(),other=new ServiceWindowSync(a,second);
  other.observe(health(),true);other.observe(health(a,b),true);expect(second).toHaveBeenCalledOnce();
});
it('keeps an interacted window and its hidden drafts in memory until explicit reload',()=>{
  const reload=vi.fn(),sync=new ServiceWindowSync(a,reload);
  sync.observe(health(),true);sync.interact();
  expect(sync.observe(health(b,b),true)).toBe('update');
  sync.observe(health(b,b),true);expect(reload).not.toHaveBeenCalled();
});
it('waits for a visible window and a complete published entry',()=>{
  const reload=vi.fn(),sync=new ServiceWindowSync(a,reload);
  sync.observe(health(),true);sync.observe(health(b,null),true);sync.observe(health(b,b),false);expect(reload).not.toHaveBeenCalled();
  sync.observe(health(b,b),true);expect(reload).toHaveBeenCalledOnce();
});
it('reports sustained downtime, recovers, and avoids repeated cached-page reloads',()=>{
  const reload=vi.fn(),sync=new ServiceWindowSync(a,reload,()=>true);
  sync.observe(health(),true);expect(sync.fail()).toBe('current');expect(sync.fail()).toBe('offline');
  expect(sync.observe(health(),true)).toBe('current');
  expect(sync.observe(health(b,b),true)).toBe('update');expect(reload).not.toHaveBeenCalled();
});
it('rejects unrelated services, cloud health and malformed build identities',()=>{
  expect(validServiceIdentity(health())).toBe(true);
  for(const value of [null,{}, {...health(),mode:'public'},{...health(),app:'other'},{...health(),instanceId:''},{...health(),clientBuild:'../old'}])expect(validServiceIdentity(value)).toBe(false);
});
let root='';afterEach(async()=>{vi.unstubAllEnvs();if(root){await rm(root,{recursive:true,force:true});root='';}});
it('keeps a stable process identity while tracking published builds and missing files',async()=>{
  root=await mkdtemp(join(tmpdir(),'butler-window-sync-'));await mkdir(join(root,'dist/client'),{recursive:true});
  const read=serviceIdentity(root),initial=await read();expect(initial.clientBuild).toBeNull();
  await writeFile(join(root,'dist/client/index.html'),`<meta name="butler-build" content="${a}">`);
  expect(await read()).toEqual({...initial,clientBuild:a});
  await writeFile(join(root,'dist/client/index.html'),`<meta name="butler-build" content="${b}">`);
  expect(await read()).toEqual({...initial,clientBuild:b});
  expect((await serviceIdentity(root)()).instanceId).not.toBe(initial.instanceId);
});

it('accepts channel build IDs and follows build metadata after publication',async()=>{
 root=await mkdtemp(join(tmpdir(),'butler-build-sync-'));await mkdir(join(root,'dist/client'),{recursive:true});
 await writeFile(join(root,'dist/client/index.html'),'<div id="root"></div>');
 const buildId='development-20261015150739840-827ce4fd';
 await writeFile(join(root,'dist/client/build-info.json'),JSON.stringify({format:1,application:'mac-butler',version:'0.1.0',buildId,builtAt:'2026-10-15T00:00:00.000Z',revision:null,apiVersion:1}));
 const identity=await serviceIdentity(root)();expect(identity.clientBuild).toBe(buildId);expect(validServiceIdentity({...identity,app:'mac-butler',mode:'local'})).toBe(true);
});

it('captures its launcher identity at startup while frontend files can change',async()=>{
 root=await mkdtemp(join(tmpdir(),'butler-launch-identity-'));
 vi.stubEnv('MAC_BUTLER_LAUNCH_ID',a);const identity=serviceIdentity(root);
 vi.stubEnv('MAC_BUTLER_LAUNCH_ID',b);
 expect((await identity()).launchId).toBe(a);
 expect((await serviceIdentity(root)()).launchId).toBe(b);
 vi.stubEnv('MAC_BUTLER_LAUNCH_ID','malformed');expect((await serviceIdentity(root)()).launchId).toBeUndefined();
});
