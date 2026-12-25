import {expect,it} from 'vitest';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {realDailyChrome} from './helpers/real-daily-chrome';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import {DailyPreviewAssembler} from '../src/shared/daily-chrome-preview-wire';

it('reconstructs an existing document and its styles after the backend service is recreated',async()=>{
 const site=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><style>#editor{color:rgb(12,34,56)}</style><h1>Cold restore</h1><input id="editor" value="retained">');});
 await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 const f=await realDailyChrome(),owner={kind:'local'} as const,registryPath=join(f.directory,'owned.json');
 let service=new DailyChromeBrowserService(new DailyChromeHost(f.bridge,{registryPath}));
 try{
  const tab=await service.open(owner,{requestId:randomUUID(),url:`http://127.0.0.1:${(site.address() as {port:number}).port}/`});
  await expect.poll(()=>JSON.stringify(service.host.get('local',tab.tabId).snapshot())).toContain('retained');
  await service.close();service=new DailyChromeBrowserService(new DailyChromeHost(f.bridge,{registryPath}));await service.restore();
  expect(service.list(owner).tabs.map(t=>t.tabId)).toEqual([tab.tabId]);
  await expect.poll(()=>JSON.stringify(service.host.get('local',tab.tabId).snapshot()),{timeout:10000}).toContain('retained');
  const source=service.host.get('local',tab.tabId),assembler=new DailyPreviewAssembler();
  await expect.poll(()=>{let cursor=0,found=false;for(let n=0;n<50;n++){const page=source.preview.read(cursor);cursor=page.cursor;for(const packet of page.events){const event=assembler.read(packet);if(event?.kind==='inline-styles'&&event.styles.some(s=>s.text.includes('#editor')))found=true;}if(!page.more)break;}return found;}).toBe(true);
 }finally{await service.close();await f.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));}
},30000);
