import {expect,test} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

test('browser realm bootstrap also works under the CLI tsx loader, not just the test transformer',async()=>{
 const code=`import {createServer} from 'node:http';import {chromium} from 'playwright-core';import {dailyChromeBootstrap} from './src/server/browser/chrome/source-bootstrap.ts';import {BrowserSourceMedia} from './src/shared/browser-source/media.ts';const server=createServer((_q,r)=>r.end('<body><h1>CLI bootstrap</h1><video></video>'));await new Promise(r=>server.listen(0,'127.0.0.1',r));const b=await chromium.launch();try{const p=await b.newPage();await p.goto('http://127.0.0.1:'+server.address().port);await p.evaluate(()=>window.__butlerDailyNativeEmit=value=>(window.__events??=[]).push(JSON.parse(value)));await p.evaluate(dailyChromeBootstrap());const events=await p.evaluate(()=>window.__events);process.stdout.write(JSON.stringify({initial:events.some(e=>e.kind==='initial'),styles:events.some(e=>e.kind==='styles'),active:await p.evaluate(()=>!!window.__butlerChromeCollector?.active)}));}finally{await b.close();server.closeAllConnections();await new Promise(r=>server.close(r));}`;
 const result=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',code],{cwd:process.cwd(),timeout:20000});expect(JSON.parse(result.stdout)).toEqual({initial:true,styles:true,active:true});
},25000);
