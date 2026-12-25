import {expect,it,vi} from 'vitest';
import {createBrowserLabService} from '../src/server/browser-lab/service';
import {browserLabOwner} from '../src/server/browser-lab/authorization';
import type {BrowserLabOwner,RuntimeState} from '../src/server/browser-lab/types';

const owner:BrowserLabOwner={kind:'paired',principal:{computerId:'computer-a',sessionId:'pair-a',origin:'https://butler.test',preview:true}};
function fixture(){
 let state:RuntimeState='stopped',channel='development',enabled=true;const valid=new Set(['pair-a','pair-b']);
 const runtime={status:async()=>state,start:vi.fn(async()=>{state='running';}),stop:vi.fn(async()=>{state='stopped';}),getUpstreamPassword:async()=>'server-only-password'},close=vi.fn(async()=>{}),proxyFactory=vi.fn(async(_options:any)=>({close}));
 const options={runtime,proxyFactory,channel:()=>channel,previewEnabled:()=>enabled,computerId:()=> 'computer-a',publicOrigin:()=> 'https://butler.test',isSessionValid:(id:string)=>valid.has(id)};
 return {options,runtime,close,valid,setState:(value:RuntimeState)=>{state=value;},setChannel:(value:string)=>{channel=value;},disable:()=>{enabled=false;}};
}
it('stableBuildCannotStartEvenWithStaleDevUi and keeps its capability unavailable',async()=>{
 const f=fixture();f.setChannel('stable');const service=createBrowserLabService(f.options);
 expect(await service.status({kind:'local'})).toMatchObject({available:false,state:'stopped'});
 await expect(service.open(owner)).rejects.toMatchObject({status:403});await expect(service.stop({kind:'local'})).rejects.toMatchObject({status:403});expect(f.runtime.start).not.toHaveBeenCalled();await service.close();
});
it('rejectsSelfReportedOwnerAndOtherComputer and does not borrow the Chrome owner',async()=>{
 const f=fixture(),service=createBrowserLabService(f.options);
 for(const principal of [{...owner.principal,computerId:'computer-b'},{...owner.principal,preview:false},{...owner.principal,origin:'https://evil.test'},{...owner.principal,sessionId:'missing'}])await expect(service.open({kind:'paired',principal})).rejects.toMatchObject({status:403});
 expect(()=>browserLabOwner({accessMode:'public',humanBrowserOwner:{kind:'paired',computerId:'computer-a',sessionId:'pair-a',origin:'https://butler.test'},signal:new AbortController().signal,assertAuthorized(){},csrfToken:'csrf'})).toThrow();
 await service.close();
});
it('openStopRaceHasNoLateService and closes a proxy that finishes starting after stop',async()=>{
 const f=fixture();let release!:(value:{close:()=>Promise<void>})=>void;f.options.proxyFactory=vi.fn(()=>new Promise(resolve=>{release=resolve;})) as any;
 const service=createBrowserLabService(f.options),opening=service.open(owner);await vi.waitFor(()=>expect(f.options.proxyFactory).toHaveBeenCalledOnce());
 await service.stop(owner);expect(await service.status(owner)).toMatchObject({state:'stopped'});release({close:f.close});await expect(opening).rejects.toThrow(/取消|cancel/i);expect(f.close).toHaveBeenCalledOnce();await service.close();
});
it('retains one controlling pair and revokes its launch sessions with preview or pairing',async()=>{
 const f=fixture(),service=createBrowserLabService(f.options);const result=await service.open(owner);expect(result.url).toMatch(/^https:\/\/124\.222\.223\.85:8449\/#launch=[\w-]{43}$/);
 const other:BrowserLabOwner={kind:'paired',principal:{...owner.principal,sessionId:'pair-b'}};
 await expect(service.stop(other)).rejects.toMatchObject({status:403});await expect(service.open(other)).rejects.toMatchObject({status:403});
 f.disable();service.closeInvalid();await vi.waitFor(()=>expect(f.close).toHaveBeenCalledOnce());expect(await f.runtime.status()).toBe('stopped');await service.close();
});
it('waits for an already requested stop before reporting shutdown complete',async()=>{
 const f=fixture();let release!:()=>void;f.close=vi.fn(()=>new Promise<void>(resolve=>{release=resolve;}));f.options.proxyFactory=vi.fn(async()=>({close:f.close}));
 const service=createBrowserLabService(f.options);await service.open(owner);const stopping=service.stop(owner);await vi.waitFor(()=>expect(f.close).toHaveBeenCalledOnce());
 let finished=false;const closing=service.close().then(()=>{finished=true;});await new Promise(resolve=>setTimeout(resolve,10));
 try{expect(finished).toBe(false);}finally{release();await Promise.allSettled([stopping,closing]);}
});
it('waits for a cancelled late proxy to close during shutdown',async()=>{
 const f=fixture();let release!:(proxy:{close:()=>Promise<void>})=>void;f.options.proxyFactory=vi.fn(()=>new Promise(resolve=>{release=resolve;})) as any;
 const service=createBrowserLabService(f.options),opening=service.open(owner);await vi.waitFor(()=>expect(f.options.proxyFactory).toHaveBeenCalledOnce());
 let finished=false;const closing=service.close().then(()=>{finished=true;});await new Promise(resolve=>setTimeout(resolve,10));
 try{expect(finished).toBe(false);}finally{release({close:f.close});await Promise.allSettled([opening,closing]);}
 expect(f.close).toHaveBeenCalledOnce();
});

it('rejects a dead gateway launch and permits recovery after explicitly stopping its owned runtime',async()=>{
 const f=fixture(),service=createBrowserLabService(f.options);try{await service.open(owner);f.setState('failed');await expect(service.open(owner)).rejects.toMatchObject({status:503});expect(f.runtime.start).toHaveBeenCalledTimes(1);await service.stop(owner);await service.open(owner);expect(f.runtime.start).toHaveBeenCalledTimes(2);}finally{await service.close();}
});
