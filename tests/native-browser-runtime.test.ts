import {test,expect} from 'vitest';
import {mkdtemp,readFile,stat,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {prepareNativeBrowserBridge} from '../src/server/native-browser/runtime';
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import type {ChromeSourcePort} from '../src/server/browser/chrome/source';
test('native page registration is private, stable across restart and refuses corrupt credentials',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'native-browser-runtime-'));try{const first=await prepareNativeBrowserBridge({dataDir:dir,port:4327});first.dispose();const path=join(dir,'native-browser.json'),a=JSON.parse(await readFile(path,'utf8'));expect((await stat(path)).mode&0o777).toBe(0o600);expect(a.endpoint).toBe('ws://127.0.0.1:4327/api/native/desktop-browser');const second=await prepareNativeBrowserBridge({dataDir:dir,port:4328});second.dispose();const b=JSON.parse(await readFile(path,'utf8'));expect(b.token).toBe(a.token);expect(b.endpoint).toContain(':4328/');await writeFile(path,'corrupt');await expect(prepareNativeBrowserBridge({dataDir:dir,port:4327})).rejects.toThrow();expect(await readFile(path,'utf8')).toBe('corrupt');}finally{await rm(dir,{recursive:true,force:true});}
});
test('ordinary native browser reports a missing app without starting a headless replacement',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'native-browser-missing-'));const bridge=await prepareNativeBrowserBridge({dataDir:dir,port:4327}),service=new DailyChromeBrowserService(new DailyChromeHost(bridge),{source:'native-browser'});try{const status=service.list({kind:'local'});expect(status.source).toBe('native-browser');expect(status.connected).toBe(false);expect(status.setupMessage).toContain('云舱');expect(status.setupMessage).not.toContain('扩展');await expect(service.open({kind:'local'},{requestId:randomUUID(),url:'https://fixture.test/'})).rejects.toMatchObject({status:503});expect(bridge.state.connected).toBe(false);}finally{await service.close();bridge.dispose();await rm(dir,{recursive:true,force:true});}
});

test('native embedded content expansion reaches the owned frame instead of being rejected as an unsupported source',async()=>{
 let emit:Parameters<ChromeSourcePort['onEvent']>[0]=()=>{};const commands:unknown[]=[],port:ChromeSourcePort={state:{connected:true,epoch:randomUUID(),capabilities:{networkStream:true,feedbackProtocol:1}},onEvent(fn){emit=fn;return()=>{};},onConnection:()=>()=>{},create:async()=>({sourceId:randomUUID(),value:{}}),call:async(_owner,_id,command)=>{commands.push(command);return{};},recover(){},adopt(){},releasePending:async()=>{}};
 const service=new DailyChromeBrowserService(new DailyChromeHost(port),{source:'native-browser'});try{const tab=await service.open({kind:'local'},{requestId:randomUUID()});emit(tab.tabId,{kind:'source.navigation',documentId:randomUUID(),url:'https://fixture.test/'});const frameDocumentId=randomUUID(),result=await service.command({kind:'local'},{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!,requestId:randomUUID(),seq:1,action:{kind:'loadMore',nodeId:1,frameDocumentId,generation:1}});expect(result.phase).toBe('dispatched');expect(commands.at(-1)).toMatchObject({kind:'feedback',action:{kind:'loadMore',frameDocumentId}});}finally{await service.close();}
});
