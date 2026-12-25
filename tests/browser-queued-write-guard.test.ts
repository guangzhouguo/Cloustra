import {expect,test} from 'vitest';
import {randomUUID} from 'node:crypto';
import {StandaloneChromiumSource} from '../src/server/browser/standalone/source';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {DailyChromeSource} from '../src/server/browser/daily-chrome/source';
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import {SelectableBrowserBackend} from '../src/server/browser/selectable';
import {SourceFeedbackJournal} from '../src/shared/browser-source/feedback-journal';
test.each(['click','navigate'] as const)('source switch rejects a queued %s before native dispatch, not after its effect',async kind=>{
 const owner={kind:'local'} as const,id=randomUUID(),doc=randomUUID(),effects:string[]=[],engine=new StandaloneChromiumSource({profileDir:'/unused-no-browser-process'});engine.state.connected=true;let release=()=>{},entered=()=>{};const gate=new Promise<void>(r=>release=r),queued=new Promise<void>(r=>entered=r);
 const native={id,owner:'local',documentId:doc,closed:false,tail:gate,pointer:{x:1,y:1,down:false},journal:new SourceFeedbackJournal(),cdp:{async send(method:string,params:any){effects.push(method);return method==='Runtime.evaluate'?{result:{value:params.expression.includes('getClientRects')?{x:20,y:20}:undefined}}:{};}}};(engine as any).sources.set(id,native);const call=engine.call.bind(engine);engine.call=(...args)=>{const work=call(...args);if(args[2].kind==='feedback'||args[2].kind==='navigate')entered();return work;};
 const host=new DailyChromeHost(engine),source=new DailyChromeSource(id,'local',engine);(host as any).sources.set(id,source);source.accept({kind:'source.navigation',documentId:doc,url:'https://fixture.test/'});const backend=new DailyChromeBrowserService(host,{source:'standalone-chromium'});(backend as any).register(source);const router=new SelectableBrowserBackend({list:()=>({available:true,tabs:[]}),close:async()=>{}} as any,backend);
 try{await router.selectSource(owner,{source:'standalone',requestId:randomUUID()});const tab=router.list(owner).tabs[0],work=router.command(owner,{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!,viewId:tab.view!.viewId,requestId:randomUUID(),seq:1,action:kind==='click'?{kind:'click',nodeId:1}:{kind:'navigate',url:'https://fixture.test/next'}}).catch(e=>e);await queued;await router.selectSource(owner,{source:'default',requestId:randomUUID()});release();expect(await work).toMatchObject({status:409});expect(effects).toEqual([]);}finally{release();await host.dispose();}
});
