import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createBrowserPagesHandlers} from '../src/server/remote/browser-pages.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {executableHandlers} from '../src/server/remote/domain.js';
import {matchRemoteCall} from '../src/shared/remote/registry.js';
import {isAllowedPublicRequest} from '../src/server/public-policy.js';
const context={accessMode:'local' as const,csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}};
it('host catalogue is public-route eligible but authorization must remain valid through the read',async()=>{
 expect(isAllowedPublicRequest('GET','/api/browser/pages')).toBe(true);
 let allowed=true;const gateway={connected:true,async callHost(){allowed=false;return {epoch:randomUUID(),pages:[]};}};
 const dispatch=createRemoteDispatcher(executableHandlers(createBrowserPagesHandlers(gateway as any)));
 const call=matchRemoteCall('GET','/api/browser/pages')!;expect(call).not.toBeNull();
 expect((await dispatch(call,{...context,assertAuthorized(){if(!allowed)throw Object.assign(Error('revoked'),{status:403});}})).status).toBe(403);
});
it('disconnected host is not reported as an empty directory',async()=>{const dispatch=createRemoteDispatcher(executableHandlers(createBrowserPagesHandlers()));expect((await dispatch(matchRemoteCall('GET','/api/browser/pages')!,context)).status).toBe(503);});
it('browser login endpoints expose only metadata controls; remote login creation and agent reads remain unavailable',()=>{expect(isAllowedPublicRequest('GET','/api/browser/login')).toBe(true);for(const action of ['claim','complete','detach','cancel'])expect(isAllowedPublicRequest('POST','/api/browser/login/'+action)).toBe(true);for(const action of ['request','read','cookies'])expect(isAllowedPublicRequest('POST','/api/browser/login/'+action)).toBe(false);});

import {PageRegistry} from '../src/server/native-browser/page-registry.js';
it('allows a paired controller to move a known page only while authorized, with no raw path or local tab ID',async()=>{
 const registry=new PageRegistry(),events:string[]=[];
 let allowed=true;
 const source=registry.connect('host',{host:true,name:'Mini',authorized:()=>true,call:async c=>{
  events.push(String(c.kind));
  if(c.kind==='export')return {url:'https://a.test/',entries:[{url:'https://a.test/',title:'A'}],index:0,revision:1};
  return {closed:true};
 }});
 const target=registry.connect('receiver',{host:false,name:'Air',authorized:()=>true,call:async c=>{
  if(c.kind==='prepare-local')allowed=false;
  return {id:'target-local',revision:1,local:true};
 }});
 registry.register(source,[{id:'internal-id',title:'A',url:'https://a.test/hidden?q=one',kind:'native',profile:'daily',revision:1}]);
 const gateway={connected:true,callHost:async()=>({epoch:randomUUID(),pages:[]})};
 const dispatch=createRemoteDispatcher(executableHandlers(createBrowserPagesHandlers(gateway as any,undefined,{registry} as any)));
 const list=await dispatch(matchRemoteCall('GET','/api/browser/pages')!,context);
 expect(JSON.stringify(list)).not.toMatch(/hidden|internal-id/);
 const id=registry.list(source).pages[0].id;
 const send=matchRemoteCall('POST','/api/browser/pages/send',{pageId:id,sourceId:source.publicId,destinationId:target.publicId});
 expect(send).toBeTruthy();
 const result=await dispatch(send!,{...context,assertAuthorized(){if(!allowed)throw Object.assign(Error('revoked'),{status:403});}});
 expect(result.status).toBe(403);expect(events).not.toContain('release');
 expect((await dispatch(send!,context)).status).toBe(200);
 expect(registry.list(source).pages).toHaveLength(0);
});

it('labels only host-owned background sources for desktop, web and legacy readers',async()=>{
 const registry=new PageRegistry();
 registry.isPostOfficeSource=id=>id==='mail';
 const device={name:'Air',authorized:()=>true,call:async()=>({})};
 const host=registry.connect('host',{...device,host:true}),peer=registry.connect('air',{...device,host:false});
 const page={id:'mail',title:'Inbox',url:'https://mail.google.com/mail/',kind:'background',profile:'daily',revision:1};
 registry.register(host,[page,{...page,id:'manual'}]);
 registry.register(peer,[page]);
 const desktop=registry.list(peer).pages;
 expect(desktop.map(p=>!!p.postOffice)).toEqual([false,true,false]);
 expect(desktop.find(p=>p.postOffice)?.localId).toBeUndefined();
 const legacy={id:page.id,title:page.title,url:page.url,kind:page.kind,profile:page.profile,state:'available'};
 const gateway={connected:true,callHost:async()=>({epoch:randomUUID(),pages:[legacy,{...legacy,id:'manual'}]})};
 const dispatch=createRemoteDispatcher(executableHandlers(createBrowserPagesHandlers(gateway as any,undefined,{registry} as any)));
 const result=await dispatch(matchRemoteCall('GET','/api/browser/pages')!,context);
 if(result.kind!=='json')throw Error('Expected a directory response');
 const body=result.body as {pages:{postOffice?:boolean}[];directory:{pages:{postOffice?:boolean}[]}};
 expect(body.pages.map(p=>!!p.postOffice)).toEqual([true,false]);
 expect(body.directory.pages.map(p=>!!p.postOffice)).toEqual([true,false,false]);
 registry.register(host,[{...page,kind:'native'}]);
 expect(registry.overview().pages.some(p=>p.postOffice)).toBe(false);
});
