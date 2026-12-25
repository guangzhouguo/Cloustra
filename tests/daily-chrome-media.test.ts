import {it,expect} from 'vitest';
import {dailyChromeCommandSchema} from '../src/shared/daily-chrome';
import {dailyMediaNativeSchema} from '../src/shared/daily-chrome-media';
import {DailyChromeMedia} from '../src/server/browser/daily-chrome/media';
import {DailyChromeSource} from '../src/server/browser/daily-chrome/source';
it('keeps media commands typed, document fenced, and separate from raw protocol or URLs',()=>{
 expect(dailyMediaNativeSchema.safeParse({kind:'start',id:crypto.randomUUID(),requestId:crypto.randomUUID(),mime:'arbitrary'}).success).toBe(false);
 expect(dailyMediaNativeSchema.safeParse({kind:'control',id:crypto.randomUUID(),seq:1,action:{kind:'evaluate',expression:'x'}}).success).toBe(false);
 expect(dailyChromeCommandSchema.safeParse({kind:'media',documentId:crypto.randomUUID(),action:{kind:'list'}}).success).toBe(true);
});
it('uses complete small MP4 bytes only, never calls a blob URL a downloadable movie, and validates reads',async()=>{
 const calls:any[]=[],id=crypto.randomUUID(),source=new DailyChromeSource(crypto.randomUUID(),'owner',{call:async(_owner:string,_id:string,c:any)=>{calls.push(c);return [{id,kind:'video',title:'clip',time:0,duration:2,paused:true,ready:4,width:320,height:180,src:'https://source.test/clip.mp4'}];}} as any);source.accept({kind:'source.navigation',documentId:crypto.randomUUID(),url:'https://source.test/'});const media=new DailyChromeMedia(source);
 source.resources.accept({kind:'network.response',requestId:'movie',url:'https://source.test/clip.mp4',mime:'video/mp4',status:200});source.resources.accept({kind:'network.chunk',requestId:'movie',data:Buffer.from('mp4').toString('base64')});expect((await media.list())[0]).not.toHaveProperty('resourceId');source.resources.accept({kind:'network.end',requestId:'movie'});const item=(await media.list())[0];expect(item.resourceId).toBeTruthy();expect(item).not.toHaveProperty('src');expect(media.asset(id,0)).toMatchObject({mime:'video/mp4',offset:0,size:3});expect(()=>media.asset(id,1)).toThrow();
 const before=calls.length;source.accept({kind:'source.navigation',documentId:crypto.randomUUID(),url:'https://source.test/new'});await expect(media.run({kind:'control',id,seq:1,action:{kind:'play'}})).rejects.toMatchObject({status:409});expect(calls).toHaveLength(before);
});
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
it('evicts settled media receipts while keeping an old write from replaying after 1024 controls',async()=>{
 let writes=0;const port={state:{connected:true,epoch:crypto.randomUUID(),capabilities:{networkStream:true,feedbackProtocol:1,media:['mse']}},create:async()=>({sourceId:crypto.randomUUID(),value:{}}),call:async()=>{writes++;return {};},onEvent:()=>()=>{},onConnection:()=>()=>{},recover(){},adopt(){}} as any,service=new DailyChromeBrowserService(new DailyChromeHost(port));try{const tab=await service.open({kind:'local'},{requestId:crypto.randomUUID()}),source=service.host.get('local',tab.tabId);source.accept({kind:'source.navigation',documentId:crypto.randomUUID(),url:'https://source.test/'});const first={tabId:tab.tabId,documentId:source.state.documentId,leaseId:tab.leaseId!,requestId:crypto.randomUUID(),writeSeq:1,command:{kind:'control',id:crypto.randomUUID(),seq:1,action:{kind:'pause'}}} as any;for(let n=1;n<=1100;n++)await service.media({kind:'local'},n===1?first:{...first,requestId:crypto.randomUUID(),writeSeq:n,command:{...first.command,seq:n}},new AbortController().signal);const before=writes;await expect(service.media({kind:'local'},first,new AbortController().signal)).rejects.toMatchObject({status:409});expect(writes).toBe(before);}finally{await service.close();}
});
