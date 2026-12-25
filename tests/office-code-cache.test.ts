import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect,it,vi} from 'vitest';

it.each([false,true])('retires the legacy worker without intercepting requests or touching saved data (claim failure: %s)',async failed=>{
 const handlers:Record<string,(event:any)=>void>={},unregister=vi.fn().mockResolvedValue(true),claim=failed?vi.fn().mockRejectedValue(Error('closed client')):vi.fn().mockResolvedValue(undefined),skipWaiting=vi.fn().mockResolvedValue(undefined),caches={open:vi.fn(),delete:vi.fn()};
 runInNewContext(readFileSync(new URL('../public/office-cache-sw.js',import.meta.url),'utf8'),{caches,self:{registration:{unregister},clients:{claim},skipWaiting,addEventListener:(name:string,handler:any)=>{handlers[name]=handler;}}});
 const jobs:Promise<unknown>[]=[];handlers.install({waitUntil:(job:Promise<unknown>)=>jobs.push(job)});handlers.activate({waitUntil:(job:Promise<unknown>)=>jobs.push(job)});await Promise.all(jobs);
 expect(skipWaiting).toHaveBeenCalledOnce();expect(claim).toHaveBeenCalledOnce();expect(unregister).toHaveBeenCalledOnce();expect(handlers.fetch).toBeUndefined();expect(caches.open).not.toHaveBeenCalled();expect(caches.delete).not.toHaveBeenCalled();
});
