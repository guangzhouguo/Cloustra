import {afterEach,expect,it,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {mkdtemp,rm,mkdir,writeFile,readFile,stat,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBrowserLabRuntime} from '../src/server/browser-lab/runtime';
import type {RuntimeManifest} from '../src/server/browser-lab/types';

const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'browser-lab-runtime-'));roots.push(root);
 const gatewayEntry=join(root,'source/packages/gateway/dist/main.mjs');await mkdir(join(gatewayEntry,'..'),{recursive:true});await writeFile(gatewayEntry,'');
 const manifest:RuntimeManifest={upstreamCommit:'2c9fb2a8ba89def4f655bccc7739bb598e95a740',nodeVersion:'22.23.1',pnpmVersion:'9.15.9',nodePath:process.execPath,gatewayEntry,viewerRoot:join(root,'source/packages/viewer/dist')};
 const child=Object.assign(new EventEmitter(),{pid:424242,exitCode:null as number|null,signalCode:null as string|null});
 const terminate=vi.fn(async()=>{child.exitCode=0;child.emit('exit',0,null);});
 const spawn=vi.fn((_file:string,_args:readonly string[],_options:any)=>child as any);
 return {root,manifest,spawn,terminate,child,checkPorts:vi.fn(async()=>{}),waitReady:vi.fn(async()=>{})};
}
it('coalescesStartAndCancelsLateLaunch without leaking a newly started process',async()=>{
 const f=await fixture(),runtime=createBrowserLabRuntime(f);await Promise.all([runtime.start(),runtime.start()]);
 expect(f.spawn).toHaveBeenCalledTimes(1);expect(await runtime.status()).toBe('running');await runtime.stop();expect(await runtime.status()).toBe('stopped');expect(f.terminate).toHaveBeenCalledTimes(1);
 const g=await fixture();let ready!:()=>void;g.waitReady=vi.fn(()=>new Promise<void>(resolve=>{ready=resolve;}));const late=createBrowserLabRuntime(g),pending=late.start();
 await vi.waitFor(()=>expect(g.waitReady).toHaveBeenCalledOnce());await late.stop();ready();await expect(pending).rejects.toThrow(/取消|cancel/i);expect(await late.status()).toBe('stopped');expect(g.terminate).toHaveBeenCalledTimes(1);
});
it('refusesOccupiedPortsAndForeignPid without executing or adopting another process',async()=>{
 const f=await fixture();f.checkPorts=vi.fn(async()=>{throw Error('端口已占用');});await writeFile(join(f.root,'process.json'),JSON.stringify({pid:process.pid,nonce:'foreign'}));
 const runtime=createBrowserLabRuntime(f);await expect(runtime.start()).rejects.toThrow('端口已占用');await runtime.stop();expect(f.spawn).not.toHaveBeenCalled();expect(f.terminate).not.toHaveBeenCalled();
 expect(JSON.parse(await readFile(join(f.root,'process.json'),'utf8')).nonce).toBe('foreign');
});
it('keeps gateway credentials private and does not inherit unsafe test configuration',async()=>{
 const f=await fixture(),runtime=createBrowserLabRuntime(f),password=await runtime.getUpstreamPassword();expect(password.length).toBeGreaterThanOrEqual(43);
 expect(await runtime.getUpstreamPassword()).toBe(password);expect((await stat(join(f.root,'secrets/runtime.json'))).mode&0o777).toBe(0o600);
 vi.stubEnv('MIRROR_E2E','1');try{await runtime.start();const options=f.spawn.mock.calls[0][2] as any;expect(options.env.MIRROR_E2E).not.toBe('1');expect(options.env.MIRROR_ACCESS_PASSWORD).toBe(password);expect(JSON.stringify(f.spawn.mock.calls[0][1])).not.toContain(password);expect(options.env.CHROME_USER_DATA_DIR).toBe(join(f.root,'profile'));expect(await realpath(join(f.root,'profile/downloads'))).toBe(await realpath(join(f.root,'downloads')));expect(await realpath(join(f.root,'profile/asset-cache'))).toBe(await realpath(join(f.root,'cache')));}
 finally{vi.unstubAllEnvs();await runtime.stop();}
});
it('publishes one complete secret record when two owners initialize concurrently',async()=>{
 const f=await fixture();const a=createBrowserLabRuntime(f),b=createBrowserLabRuntime(f);
 const [first,second]=await Promise.all([a.getUpstreamPassword(),b.getUpstreamPassword()]);
 expect(first).toBe(second);expect((await readFile(join(f.root,'secrets/runtime.json'),'utf8')).length).toBeGreaterThan(100);
});
it('observes asynchronous spawn errors even when no process PID is published',async()=>{
 const f=await fixture();(f.child as any).pid=undefined;f.spawn=vi.fn(()=>{queueMicrotask(()=>f.child.emit('error',Error('spawn failed')));return f.child as any;});
 await expect(createBrowserLabRuntime(f).start()).rejects.toThrow('无法启动');await new Promise(resolve=>setTimeout(resolve,10));
});
