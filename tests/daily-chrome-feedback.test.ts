import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {dailyChromeFixture} from './helpers/daily-chrome-fixture';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {DailyChromeCapture} from '../src/server/browser/daily-chrome/capture';
it('sends one typed feedback operation instead of a native request for every keyboard/mouse step',async()=>{
 const f=await dailyChromeFixture(),host=new DailyChromeHost(f.bridge);try{const source=await host.open('owner'),documentId=randomUUID(),requests:any[]=[];f.port.onMessage.addListener(value=>{if(value.type==='request')requests.push(value);});f.api.debugger.onEvent.emit({tabId:2},'Runtime.executionContextCreated',{context:{id:7,auxData:{isDefault:true,frameId:'frame-2'}}});f.api.debugger.onEvent.emit({tabId:2},'Runtime.bindingCalled',{name:'__butlerDailyNativeEmit',executionContextId:7,payload:JSON.stringify({kind:'navigation',documentId,url:'https://example.com/'})});await expect.poll(()=>source.nativeDocumentId).toBe(documentId);
  await new DailyChromeCapture(source).apply({kind:'edit',nodeId:1,value:'typed'},randomUUID(),1,()=>{});expect(requests.filter(r=>r.command.kind==='feedback')).toHaveLength(1);expect(requests.filter(r=>r.command.kind==='protocol')).toHaveLength(0);
 }finally{host.dispose();await f.close();}
});
