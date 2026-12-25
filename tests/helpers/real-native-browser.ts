import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {expect} from 'vitest';
import {WebSocketServer} from 'ws';
import {prepareNativeBrowserBridge} from '../../src/server/native-browser/runtime';
import {DailyChromeHost} from '../../src/server/browser/daily-chrome/host';
import {DailyChromeBrowserService} from '../../src/server/browser/daily-chrome/service';
const require=createRequire(import.meta.url);
/** Disposable native views using the same source and renderer contracts as the app. */
export async function realNativeBrowser(){
 await promisify(execFile)(process.execPath,['scripts/prepare-desktop-browser.mjs'],{timeout:30000});
 const directory=await mkdtemp(join(tmpdir(),'native-surface-')),server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
 const bridge=await prepareNativeBrowserBridge({dataDir:directory,port:(server.address()as{port:number}).port}),wss=new WebSocketServer({server});wss.on('connection',(socket,request)=>bridge.attach(socket,{authorization:request.headers.authorization,origin:request.headers.origin}));
 const service=new DailyChromeBrowserService(new DailyChromeHost(bridge),{source:'native-browser'}),env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[key];
 const child=spawn(require('../../native/desktop/node_modules/electron'),['native/desktop/test/native-surface-source-driver.mjs',directory],{env,stdio:['pipe','pipe','pipe']});let stderr='';child.stdout.on('data',()=>{});child.stderr.on('data',part=>stderr=(stderr+part).slice(-4000));
 const close=async()=>{await service.close();if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.stdin.end('close\n');const timer=setTimeout(()=>child.kill(),5000);await exited;clearTimeout(timer);}bridge.dispose();for(const socket of wss.clients)socket.terminate();wss.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});};
 try{await expect.poll(()=>bridge.state.connected,{timeout:15000}).toBe(true);return{directory,service,close};}catch(error){await close();throw Error(stderr+'\n'+String(error));}
}
