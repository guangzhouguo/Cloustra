import {it,expect} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright-core';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';

it.each(['chrome','webkit'] as const)('allows owned blob video under the real application CSP (%s)',async engine=>{
 const dir=await mkdtemp(join(tmpdir(),'butler-media-csp-')),client=join(dir,'dist/client');await mkdir(client,{recursive:true});
 await writeFile(join(client,'index.html'),'<!doctype html><video muted playsinline></video><script src="/probe.js"></script>');
 await writeFile(join(client,'probe.js'),'const Constructor=globalThis.MediaSource??globalThis.ManagedMediaSource;const source=new Constructor();source.addEventListener("sourceopen",()=>document.body.dataset.opened="true");document.querySelector("video").src=URL.createObjectURL(source);');
 const store=new Store(join(dir,'state.sqlite')),app=createApp({store,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture-token',runtime:{send:async()=>{throw Error('unused')},stop:async()=>{},close:async()=>{}}}),server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await(engine==='chrome'?chromium.launch({channel:'chrome',args:['--mute-audio']}):webkit.launch());
 try{const page=await browser.newPage();const response=await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);const csp=response!.headers()['content-security-policy'];
  expect(csp).toContain("media-src 'self' blob:");expect(csp).not.toMatch(/media-src[^;]*(?:https?:|\*)/);
  await expect.poll(()=>page.locator('body').getAttribute('data-opened'),{timeout:3000}).toBe('true');
 }finally{await browser.close();app.locals.closeUploadTransfers();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();await rm(dir,{recursive:true,force:true});}
},15000);
