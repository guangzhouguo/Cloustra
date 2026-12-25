import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {startDailyChromeExtension} from '../extensions/daily-chrome/controller';
import {dailyChromeApi} from './helpers/daily-chrome-api';

it.each(['point','focus','pressed','keydown'] as const)('fences an old document during the %s feedback step and releases held input',async step=>{
 const f=dailyChromeApi(),controller=await startDailyChromeExtension(f.api);
 try{
  await expect.poll(()=>f.messages.some(m=>m.type==='hello')).toBe(true);
  const opened=f.request({kind:'open'});await expect.poll(()=>f.response(opened.requestId)?.ok).toBe(true);
  f.api.debugger.onEvent.emit({tabId:2},'Runtime.executionContextCreated',{context:{id:7,auxData:{isDefault:true,frameId:'frame-2'}}});
  const documentId=randomUUID(),navigate=(id:string)=>f.api.debugger.onEvent.emit({tabId:2},'Runtime.bindingCalled',{name:'__butlerDailyNativeEmit',executionContextId:7,payload:JSON.stringify({kind:'navigation',documentId:id,url:'https://example.com/'})});navigate(documentId);
  const original=f.api.debugger.sendCommand;let switched=false;
  f.api.debugger.sendCommand=async(target,method,params)=>{
   const result=await original(target,method,params),p=params as any;
   if(!switched&&(step==='point'&&p?.expression?.includes('scrollIntoView(')||step==='focus'&&p?.expression?.includes('n.focus(')||step==='pressed'&&p?.type==='mousePressed'||step==='keydown'&&p?.type==='keyDown')){switched=true;navigate(randomUUID());}
   return method==='Runtime.evaluate'&&p?.expression?.includes('scrollIntoView(')?{result:{value:{x:20,y:30}}}:result;
  };
  const command=f.request({kind:'feedback',documentId,leaseId:randomUUID(),seq:1,action:step==='focus'||step==='keydown'?{kind:'key',nodeId:1,key:'Enter'}:{kind:'click',nodeId:1}},opened.sourceId);
  await expect.poll(()=>f.response(command.requestId)?.ok).toBe(false);
  const input=f.operations.filter(o=>o.kind.startsWith('Input.dispatch'));
  if(step==='point'||step==='focus')expect(input).toEqual([]);
  else if(step==='pressed')expect(input.map(x=>x.value)).toEqual([expect.objectContaining({type:'mousePressed'}),expect.objectContaining({type:'mouseReleased',buttons:0,clickCount:0})]);
  else expect(input.map(x=>x.value.type)).toEqual(['keyDown','keyUp']);
 }finally{controller.dispose();}
});

it('reattaches only its owned source on resync after a debugger detach',async()=>{
 const f=dailyChromeApi(),controller=await startDailyChromeExtension(f.api);
 try{
  await expect.poll(()=>f.messages.some(m=>m.type==='hello')).toBe(true);
  const opened=f.request({kind:'open'});await expect.poll(()=>f.response(opened.requestId)?.ok).toBe(true);
  let detached=true;const attach=f.api.debugger.attach,send=f.api.debugger.sendCommand;
  f.api.debugger.attach=async(target,version)=>{await attach(target,version);detached=false;};
  f.api.debugger.sendCommand=async(...args)=>{if(detached)throw Error('Debugger detached');return send(...args);};
  f.api.debugger.onDetach.emit({tabId:2},'replaced_with_devtools');
  const request=f.request({kind:'resync'},opened.sourceId);await expect.poll(()=>f.response(request.requestId)?.ok).toBe(true);
  expect(f.operations.filter(o=>o.kind==='attach').map(o=>o.tabId)).toEqual([2,2]);expect(f.operations.some(o=>o.tabId===1)).toBe(false);
 }finally{controller.dispose();}
});
it('returns at least a pending owned child after a full-display popup click',async()=>{
 const f=dailyChromeApi(),controller=await startDailyChromeExtension(f.api);
 try{await expect.poll(()=>f.messages.some(m=>m.type==='hello')).toBe(true);const opened=f.request({kind:'open'});await expect.poll(()=>f.response(opened.requestId)?.ok).toBe(true);const documentId=randomUUID();f.api.debugger.onEvent.emit({tabId:2},'Runtime.executionContextCreated',{context:{id:7,auxData:{isDefault:true,frameId:'frame-2'}}});f.api.debugger.onEvent.emit({tabId:2},'Runtime.bindingCalled',{name:'__butlerDailyNativeEmit',executionContextId:7,payload:JSON.stringify({kind:'navigation',documentId,url:'https://source.test/'})});const original=f.api.debugger.sendCommand;f.api.debugger.sendCommand=async(target,method,params)=>{const value=await original(target,method,params);if(method==='Input.dispatchMouseEvent'&&(params as any)?.type==='mouseReleased'){f.tabs.set(3,{id:3,url:'https://child.test/'});f.api.debugger.onEvent.emit({tabId:2},'Page.windowOpen',{url:'https://child.test/'});f.api.webNavigation.onCreatedNavigationTarget.emit({tabId:3,sourceTabId:2,sourceFrameId:0,url:'https://child.test/'});}return value;};const click=f.request({kind:'renderFeedback',documentId,leaseId:randomUUID(),seq:1,action:{kind:'click',x:20,y:20}},opened.sourceId);await expect.poll(()=>f.response(click.requestId)?.ok).toBe(true);await expect.poll(()=>f.events().some(e=>e.event.kind==='source.child')).toBe(true);expect(f.operations.some(o=>o.tabId===1)).toBe(false);
 }finally{controller.dispose();}
});
it('releases a source grant without closing the Mac tab',async()=>{const f=dailyChromeApi(),controller=await startDailyChromeExtension(f.api);try{await expect.poll(()=>f.messages.some(m=>m.type==='hello')).toBe(true);const opened=f.request({kind:'open'});await expect.poll(()=>f.response(opened.requestId)?.ok).toBe(true);const release=f.request({kind:'release'} as any,opened.sourceId);await expect.poll(()=>f.response(release.requestId)?.ok).toBe(true);await expect.poll(()=>controller.state().sourceCount).toBe(0);expect(f.tabs.has(2)).toBe(true);expect(f.operations.some(o=>o.kind==='remove')).toBe(false);}finally{controller.dispose();}});
