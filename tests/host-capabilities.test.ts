import {describe,it,expect,vi} from 'vitest';
import {HostCapabilities,capabilityReport,type HostSetup} from '../src/server/host-capabilities.js';
const setup:HostSetup={observedAt:'',archived:3,installation:{executable:'/codex',desktop:'/app',bundle:'/bundle'},automatic:{state:'prepared',message:'等待正常重启'}};
describe('host capability evidence',()=>{
 it('never equates installation or credentials with a verified connection',()=>{
  const report=capabilityReport({setup,bridge:{state:'unavailable',canSend:false,reason:'offline'},applications:[],credentialConfigured:true,cloud:'offline',paint:true});
  expect(report.features.find(f=>f.id==='codex-send')?.state).toBe('needs-action');
  expect(report.features.find(f=>f.id==='butler')?.state).toBe('partial');
  expect(report.features.find(f=>f.id==='cloud')?.state).toBe('needs-action');
  expect(JSON.stringify(report)).not.toContain('/bundle');
 });
 it('promotes Codex only after the bridge handshake succeeds',()=>{
  const report=capabilityReport({setup,bridge:{state:'ready',canSend:true,reason:'verified'},applications:[],credentialConfigured:false,cloud:'online',paint:true});
  expect(report.features.find(f=>f.id==='codex-send')).toMatchObject({state:'available',detail:'verified'});
  expect(report.features.find(f=>f.id==='cloud')?.state).toBe('available');
 });
});

it('derives readiness without treating credentials or optional mobile pairing as a live service test',()=>{
 const base={setup:{...setup,dependencies:{documents:true,layeredImages:true}},applications:[],credentialConfigured:true,cloud:'unconfigured' as const,paint:true};
 const ready=capabilityReport({...base,bridge:{state:'ready',canSend:true,reason:'verified',reasonCode:'connected'}});
 expect(ready.readiness?.state).toBe('ready');expect(ready.readiness?.steps.find(s=>s.id==='mobile')?.state).toBe('optional');
 expect(ready.readiness?.steps.find(s=>s.id==='model')?.detail).toContain('实际使用时验证');
 const partial=capabilityReport({...base,bridge:{state:'unavailable',canSend:false,reason:'not relayed',reasonCode:'relay-not-started'}});
 expect(partial.readiness?.state).toBe('partial');expect(partial.readiness?.steps.find(s=>s.id==='codex')).toMatchObject({action:'open-codex',reasonCode:'relay-not-started'});
 const empty=capabilityReport({...base,credentialConfigured:false,bridge:{state:'restart-required',canSend:false,reason:'missing',reasonCode:'shared-connection-not-installed'}});
 expect(empty.readiness?.state).toBe('needs-setup');expect(empty.readiness?.steps.find(s=>s.id==='codex')?.action).toBe('repair-codex-connection');
 expect(capabilityReport({...base,bridge:{state:'unavailable',canSend:false,reason:'bad identity',reasonCode:'connection-validation-failed'}}).readiness?.steps.find(s=>s.id==='codex')?.action).toBe('repair-codex-connection');
});
it('blocks document workflows when the local dependency probe failed',()=>{
 const report=capabilityReport({setup,bridge:{state:'ready',canSend:true,reason:'verified'},applications:[],credentialConfigured:true,cloud:'offline',paint:true});
 expect(report.readiness?.state).toBe('partial');expect(report.readiness?.steps.find(s=>s.id==='documents')).toMatchObject({state:'blocked',action:'repair-documents'});
});

it.skipIf(process.platform!=='darwin')('repairs a missing or offline daemon without installing a relay',async()=>{
 const connect=vi.fn().mockResolvedValue({canSend:false,reason:'daemon unavailable'});
 const host=new HostCapabilities({initial:setup,projectRoot:'/unused',dataDir:'/unused',
  sharing:{connect} as unknown as import('../src/server/codex-sharing.js').CodexSharing,
  bridge:vi.fn(),applications:()=>[],credentialConfigured:false,cloudUrl:()=>undefined});
 vi.stubEnv('MAC_BUTLER_CODEX_TRANSPORT','sidecar');
 try{
  await expect(host.repairCodexConnection()).rejects.toMatchObject({status:409,message:'daemon unavailable'});
  expect(connect).toHaveBeenCalledWith(true);
  connect.mockResolvedValueOnce({canSend:true});
  await host.repairCodexConnection();
  expect(connect).toHaveBeenCalledTimes(2);
 }finally{vi.unstubAllEnvs();}
});

it('distinguishes deferred document tools from missing ones',()=>{
 const report=capabilityReport({setup:{...setup,dependencies:{documents:false,layeredImages:false,deferred:true}},bridge:{state:'ready',canSend:true,reason:'verified'},applications:[],credentialConfigured:false,cloud:'online',paint:true});
 expect(report.readiness?.steps.find(s=>s.id==='documents')?.state).toBe('pending');
 for(const id of ['documents','layered-images','office-collaboration-v3']){
  expect(report.features.find(f=>f.id===id)).toMatchObject({state:'needs-action',detail:expect.stringContaining('重新检测')});
 }
 expect(report.features.find(f=>f.id==='codex-send')?.state).toBe('available');
});

it('tracks PDF and image workers independently and lets real use recover from a missing tool',async()=>{
 const host=new HostCapabilities({initial:{...setup,dependencies:{documents:false,layeredImages:false,deferred:true}},
  projectRoot:'/unused',dataDir:'/unused',bridge:async()=>({state:'ready',canSend:true,reason:'verified'}),
  applications:()=>[],credentialConfigured:true,cloudUrl:()=>undefined});
 const state=async(id:string)=>(await host.report()).features.find(f=>f.id===id)?.state;
 expect(await state('documents')).toBe('needs-action');
 host.recordRuntime('documents',true);
 expect(await state('documents')).toBe('available');
 expect(await state('layered-images')).toBe('needs-action');
 host.recordRuntime('layeredImages',false);
 expect(await state('layered-images')).toBe('unavailable');
 host.recordRuntime('layeredImages',true);
 expect(await state('layered-images')).toBe('partial');
 host.recordRuntime('documents',false);
 expect((await host.report()).readiness?.steps.find(s=>s.id==='documents')?.action).toBe('repair-documents');
});

it('keeps explicit diagnostics through later idle checks and lets a subsequent recheck replace them',async()=>{
 const {mkdtemp,rm,writeFile,mkdir}=await import('node:fs/promises');
 const {join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const root=await mkdtemp(join(tmpdir(),'cloustra-recheck-'));
 try{
  await mkdir(join(root,'scripts'));
  await writeFile(join(root,'scripts/host-setup.mjs'),`
   const manual=process.argv.includes('--check-documents');
   console.log(JSON.stringify({observedAt:'',archived:0,installation:{},automatic:{state:'manual',message:''},
    dependencies:{documents:manual,layeredImages:manual,deferred:!manual}}));
  `);
  const host=new HostCapabilities({initial:{...setup,dependencies:{documents:false,layeredImages:false,deferred:true}},
   projectRoot:root,dataDir:root,bridge:async()=>({state:'ready',canSend:true,reason:'verified'}),
   applications:()=>[],credentialConfigured:true,cloudUrl:()=>undefined});
  const state=async()=>(await host.report()).features.find(f=>f.id==='documents')?.state;
  await Promise.all([host.prepare(),host.prepare(true)]);
  await host.prepare();
  expect(await state()).toBe('available');
  host.recordRuntime('documents',false);
  await host.prepare();
  expect(await state()).toBe('unavailable');
  await host.prepare(true);
  expect(await state()).toBe('available');
 }finally{await rm(root,{recursive:true,force:true});}
});

it('runs the shared check only on request and retains independent results during idle discovery',async()=>{
 const {mkdtemp,rm,writeFile,mkdir}=await import('node:fs/promises');
 const {join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const root=await mkdtemp(join(tmpdir(),'cloustra-tools-'));
 try{
  await mkdir(join(root,'scripts'));
  await writeFile(join(root,'scripts/host-setup.mjs'),`
    if(process.argv.includes('--check-documents')) process.exit(1);
    console.log(JSON.stringify({installation:{},automatic:{state:'manual'},dependencies:{deferred:true}}));
  `);
  const checkDocuments=vi.fn(async()=>({documents:true,layeredImages:false}));
  const host=new HostCapabilities({initial:{...setup},projectRoot:root,dataDir:root,checkDocuments,
   bridge:async()=>({state:'ready',canSend:true,reason:'verified'}),
   applications:()=>[],credentialConfigured:true,cloudUrl:()=>undefined});
  await host.prepare();
  expect(checkDocuments).not.toHaveBeenCalled();
  await Promise.all([host.prepare(true),host.prepare(true)]);
  await host.prepare();
  expect(checkDocuments).toHaveBeenCalledTimes(1);
  const {features}=await host.report();
  expect(features.find(f=>f.id==='documents')?.state).toBe('available');
  expect(features.find(f=>f.id==='layered-images')?.state).toBe('unavailable');
 }finally{await rm(root,{recursive:true,force:true});}
});
