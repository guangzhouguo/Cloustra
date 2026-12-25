import {expect,test} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium,webkit} from 'playwright-core';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';
import {LocalBrowserBackend} from '../src/server/browser/local-only';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

test.each(['chromium','webkit'] as const)('restores a legacy full session as an editable local page and blocks frame transport (%s)',async engine=>{
 const directory=await mkdtemp(join(tmpdir(),'butler-local-only-')),backend=new StandaloneBrowserService({profileDir:join(directory,'profile')}),service=new LocalBrowserBackend(backend);
 const site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<!doctype html><style>body{font:18px sans-serif}iframe{height:100px;width:200px}</style><h1>Own browser</h1><input aria-label="Local input"><iframe srcdoc="embedded"></iframe><p style="height:1800px">Long page</p>');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+(site.address() as any).port;
 const ui=await dailyChromeUi(service,{stream:true}),browser=await({chromium,webkit}[engine]).launch();
 try{let tab=await backend.open({kind:'local'},{requestId:crypto.randomUUID(),url});await expect.poll(()=>backend.host.get('local',tab.tabId).capture.version).toBeGreaterThan(0);tab=backend.list({kind:'local'}).tabs[0];
 const scope={tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!,viewId:tab.view!.viewId};
 // A pre-upgrade client left this source in full mode. The new UI must exit it.
 await backend.renderMode({kind:'local'},{...scope,requestId:crypto.randomUUID(),mode:'full',width:390,height:640});
 const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true}),frames:string[]=[];page.on('request',r=>{if(/\/render\/(next|frame|input|presented)$/.test(new URL(r.url()).pathname))frames.push(r.url());});
 await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');const frame=page.frameLocator('iframe:visible');await frame.getByRole('heading',{name:'Own browser'}).waitFor();expect(backend.list({kind:'local'}).tabs[0].view?.mode).toBe('local');
 await frame.getByRole('textbox',{name:'Local input'}).fill('local edit');await expect.poll(()=>backend.host.get('local',tab.tabId).evaluate('document.querySelector("input").value')).toBe('local edit');
 await frame.locator('iframe[data-chrome-embedded]').waitFor();await frame.frameLocator('iframe').getByText('embedded',{exact:true}).waitFor();expect(await frame.locator('[data-chrome-full], [aria-label="在完整显示中打开网页组件"]').count()).toBe(0);expect(frames).toEqual([]);
 const current=backend.list({kind:'local'}).tabs[0],next={...scope,viewId:current.view!.viewId};expect(service.list({kind:'local'}).renderProtocol).toBe(0);
 await expect(service.renderMode({kind:'local'},{...next,requestId:crypto.randomUUID(),mode:'full',width:390,height:640})).rejects.toMatchObject({status:410});
 await expect(service.renderNext({kind:'local'},next as any,new AbortController().signal)).rejects.toMatchObject({status:410});
 await expect(service.renderFrame({kind:'local'},next as any)).rejects.toMatchObject({status:410});
 await expect(service.renderInput({kind:'local'},next as any)).rejects.toMatchObject({status:410});
 expect(backend.list({kind:'local'}).tabs[0].view?.mode).toBe('local');
 }finally{await browser.close();await ui.close();await service.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(directory,{recursive:true,force:true});}
},45000);
