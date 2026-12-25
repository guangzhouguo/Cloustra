import {randomUUID} from 'node:crypto';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,expect,it,vi} from 'vitest';
import {privateTemp} from './helpers/private-temp';
import {CredentialVaultService} from '../src/server/credential-vault/service';
import {credentialTools} from '../src/server/credential-vault/tools';
import type {CredentialNative} from '../src/shared/credential-vault';

const clean:Array<()=>void>=[];
afterEach(()=>{vi.unstubAllGlobals();for(const close of clean.splice(0))close();});
function fixture(operation='safe-storage',platform='darwin'){
 const dataDir=privateTemp(join(tmpdir(),'mac-request-'));
 const ids={sessionId:randomUUID(),requestId:randomUUID()},input={...ids,operation};
 const receipt={requestId:ids.requestId,operation,state:'pending'};
 const project={id:randomUUID() as string|null};
 const callHost=vi.fn(async(_command:Record<string,unknown>):Promise<unknown>=>receipt);
 const requireKeeper=vi.fn(),quickUnlock=vi.fn();
 const vault=new CredentialVaultService({requireKeeper,dataDir,macRequestHost:callHost,
  native:{} as CredentialNative,hostScreen:{quickUnlock} as never,resolveProject:()=>project.id});
 void vault.control;
 clean.push(()=>{vault.close();rmSync(dataDir,{recursive:true,force:true});});
 vi.stubGlobal('process',Object.create(process,{platform:{value:platform}}));
 const request=(args:unknown=input)=>vault.call('butler_mac_request',args);
 const status=(args:unknown=ids)=>vault.call('butler_mac_status',args);
 return {ids,input,receipt,project,vault,callHost,requireKeeper,quickUnlock,request,status};
}

it('publishes the two local Mac tools only on macOS',()=>{
 const names=credentialTools.filter(t=>t.name.startsWith('butler_mac_')).map(t=>t.name);
 expect(names).toEqual(process.platform==='darwin'?['butler_mac_request','butler_mac_status']:[]);
});

it.each([['safe-storage','storage-ready'],['install-package','installer-opened']])('requests %s once, forwarding only its validated receipt',async(operation,state)=>{
 const f=fixture(operation);
 await expect(f.request()).resolves.toEqual(f.receipt);
 expect(f.callHost).toHaveBeenCalledExactlyOnceWith({type:'mac-auth-request',...f.input});
 f.callHost.mockResolvedValue({...f.receipt,state});
 await expect(f.status({...f.ids,requestId:f.ids.requestId.toUpperCase()})).resolves.toEqual({...f.receipt,state});
 await expect(f.request()).resolves.toEqual({...f.receipt,state});
 for(const [command] of f.callHost.mock.calls.slice(1))expect(command).toEqual({type:'mac-auth-status',...f.ids});
 expect(f.requireKeeper).not.toHaveBeenCalled();expect(f.quickUnlock).not.toHaveBeenCalled();
});

it('rejects injected commands, passwords, paths, decisions and invalid session or request IDs before contacting the desktop',async()=>{
 const f=fixture();
 for(const extra of [{password:'fixture'},{path:'fixture.pkg'},{command:'example'},{approve:true},{operation:'unlock'},
  {sessionId:'invalid'},{requestId:'invalid'},{type:'mac-auth-status'}]){
  await expect(f.request({...f.input,...extra})).rejects.toThrow();
 }
 await expect(f.status(f.input)).rejects.toThrow();
 await expect(f.status()).rejects.toThrow();
 f.vault.control.pauseLocal(true,{paused:true});
 await expect(f.request()).rejects.toThrow(/暂停/);
 f.vault.control.pauseLocal(true,{paused:false});
 f.project.id=null;
 await expect(f.request()).rejects.toThrow();
 expect(f.callHost).not.toHaveBeenCalled();
});

it('binds receipts to the initiating project, session, operation and request',async()=>{
 const f=fixture();
 await f.request();
 await expect(f.status({...f.ids,sessionId:randomUUID()})).rejects.toThrow();
 await expect(f.request({...f.input,operation:'install-package'})).rejects.toThrow();
 await expect(f.status({...f.ids,requestId:randomUUID()})).rejects.toThrow();
 f.project.id=randomUUID();
 await expect(f.status()).rejects.toThrow();
 expect(f.callHost).toHaveBeenCalledTimes(1);
});

it('prevents dispatch outside darwin and suppresses results after a pause',async()=>{
 const unsupported=fixture('safe-storage','linux');
 await expect(unsupported.request()).rejects.toThrow(/Mac/);
 expect(unsupported.callHost).not.toHaveBeenCalled();
 const f=fixture();
 f.callHost.mockImplementationOnce(async()=>{f.vault.control.pauseLocal(true,{paused:true});return f.receipt;});
 await expect(f.request()).rejects.toThrow(/未确认/);
});

it('never repeats an uncertain command or relays arbitrary desktop diagnostics or mismatched states',async()=>{
 const f=fixture();
 f.callHost.mockRejectedValueOnce(Error('sensitive fixture'));
 await expect(f.request()).rejects.toThrow(/未确认/);
 expect(f.callHost).toHaveBeenCalledTimes(1);
 for(const bad of [{state:'installer-opened'},{state:'installed'},{operation:'install-package'},{requestId:randomUUID()},{stdout:'fixture'}]){
  f.callHost.mockResolvedValueOnce({...f.receipt,...bad});
  await expect(f.status()).rejects.toThrow(/未确认/);
 }
 for(const state of ['denied','unavailable','expired','unconfirmed']){
  f.callHost.mockResolvedValueOnce({...f.receipt,state});
  await expect(f.request()).resolves.toEqual({...f.receipt,state});
 }
 expect(f.callHost.mock.calls.filter(([c])=>c.type==='mac-auth-request')).toHaveLength(1);
});

it('revalidates the original request after a native decision without accepting an approval over HTTP',async()=>{
 const f=fixture();
 expect(f.vault.macRequestLive(f.input)).toBe(false);
 await f.request();
 expect(f.vault.macRequestLive(f.input)).toBe(true);
 expect(f.vault.macRequestLive({...f.input,operation:'install-package'})).toBe(false);
 expect(f.vault.macRequestLive({...f.input,approved:true})).toBe(false);
 f.project.id=null;
 expect(f.vault.macRequestLive(f.input)).toBe(false);
 expect(f.callHost).toHaveBeenCalledTimes(1);
});
