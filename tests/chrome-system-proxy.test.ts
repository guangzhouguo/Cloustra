import {it,expect,vi} from 'vitest';
import {humanBrowserUpstream} from '../src/server/browser/upstream.js';

const enabled='<dictionary> {\n HTTPEnable : 1\n HTTPProxy : 127.0.0.1\n HTTPPort : 7897\n HTTPSEnable : 1\n HTTPSProxy : 127.0.0.1\n HTTPSPort : 7897\n}';
it('uses the Mac user configured loopback HTTP proxy when the server has no proxy environment',()=>{
 expect(humanBrowserUpstream({env:{},platform:'darwin',readSystem:()=>enabled})).toBe('http://127.0.0.1:7897/');
});
it('preserves explicit local environment routing and never reads system proxies on other platforms',()=>{
 const readSystem=vi.fn(()=>enabled);
 expect(humanBrowserUpstream({env:{HTTPS_PROXY:'http://127.0.0.1:8000'},platform:'darwin',readSystem})).toBe('http://127.0.0.1:8000/');
 expect(humanBrowserUpstream({env:{},platform:'linux',readSystem})).toBeUndefined();expect(readSystem).not.toHaveBeenCalled();
});
it('ignores disabled, non-loopback, SOCKS-only and unavailable system proxy settings',()=>{
 for(const output of [enabled.replaceAll('Enable : 1','Enable : 0'),enabled.replaceAll('127.0.0.1','proxy.example'),'<dictionary> {\n SOCKSEnable : 1\n SOCKSProxy : 127.0.0.1\n SOCKSPort : 7897\n}',enabled.replaceAll('7897','70000')])expect(humanBrowserUpstream({env:{},platform:'darwin',readSystem:()=>output})).toBeUndefined();
 expect(humanBrowserUpstream({env:{},platform:'darwin',readSystem:()=>{throw Error('not available');}})).toBeUndefined();
});
