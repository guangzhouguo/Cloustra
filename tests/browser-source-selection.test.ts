import {expect,test,vi} from 'vitest';
import {SelectableBrowserBackend} from '../src/server/browser/selectable';
import type {ChromeBrowserBackend} from '../src/server/browser/chrome/source';
import type {BrowserOwner} from '../src/shared/chrome-browser';
const local={kind:'local'} as const,phone:BrowserOwner={kind:'paired',computerId:crypto.randomUUID(),sessionId:crypto.randomUUID(),origin:'https://fixture.test'};
function backend(source:string){let streamGuard=()=>{};const value={restore:async()=>{},list:(_owner:BrowserOwner,guard=()=>{})=>{guard();return {available:true,source,tabs:[]};},open:vi.fn(async(_owner,_input,guard=()=>{})=>{guard();return {}}),stream:(_owner:BrowserOwner,_scope:unknown,guard:()=>void)=>{streamGuard=guard;return {read:()=>{guard();return {};},subscribe:()=>()=>{}};},close:vi.fn(async()=>{})};return {value:value as any as ChromeBrowserBackend,check:()=>streamGuard()};}
test('experimental engine is opt-in per paired owner; existing default and other phones stay unchanged',async()=>{
 const a=backend('daily-chrome'),b=backend('standalone-chromium'),router=new SelectableBrowserBackend(a.value,b.value);expect(router.list(phone).source).toBe('daily-chrome');await router.selectSource(phone,{source:'standalone',requestId:crypto.randomUUID()});expect(router.list(phone).source).toBe('standalone-chromium');expect(router.list(local).source).toBe('daily-chrome');expect(b.value.open).not.toHaveBeenCalled();await router.close();expect(a.value.close).toHaveBeenCalledOnce();expect(b.value.close).toHaveBeenCalledOnce();
});
test('switching source revokes old stream guards and replaying an old choice cannot switch back',async()=>{
 const a=backend('daily-chrome'),b=backend('standalone-chromium'),router=new SelectableBrowserBackend(a.value,b.value),requestId=crypto.randomUUID();router.stream(phone,{tabId:crypto.randomUUID(),documentId:crypto.randomUUID(),leaseId:crypto.randomUUID()},()=>{});a.check();await router.selectSource(phone,{source:'standalone',requestId});expect(()=>a.check()).toThrow();await router.selectSource(phone,{source:'default',requestId:crypto.randomUUID()});await router.selectSource(phone,{source:'standalone',requestId});expect(router.list(phone).source).toBe('daily-chrome');await expect(router.selectSource(phone,{source:'default',requestId})).rejects.toMatchObject({status:409});
});
test('a headless default opens the independent backend and keeps daily Chrome available separately',async()=>{
 const a=backend('daily-chrome'),b=backend('standalone-chromium'),router=new SelectableBrowserBackend(a.value,b.value,'standalone');
 expect(router.list(phone)).toMatchObject({source:'standalone-chromium',selectedSource:'standalone'});
 await router.open(phone,{requestId:crypto.randomUUID(),url:'https://example.com/'});
 expect(b.value.open).toHaveBeenCalledOnce();expect(a.value.open).not.toHaveBeenCalled();
 await router.selectSource(phone,{source:'default',requestId:crypto.randomUUID()});expect(router.list(phone).source).toBe('daily-chrome');
 expect(router.list(local).source).toBe('standalone-chromium');await router.close();
});
