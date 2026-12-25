import {test,expect} from 'vitest';
import {createServer} from 'node:http';
import {WebSocketServer} from 'ws';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {prepareNativeBrowserBridge} from '../src/server/native-browser/runtime';
test('native source reconnect retains pages without replaying navigation and preserves source ownership',async()=>{
 await promisify(execFile)(process.execPath,['scripts/prepare-desktop-browser.mjs'],{timeout:30000});
 const {startNativeBrowserConnection}=await import('../native/desktop/native-browser/connection.mjs');
 const dir=await mkdtemp(join(tmpdir(),'native-browser-connection-')),server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const bridge=await prepareNativeBrowserBridge({dataDir:dir,port:(server.address()as{port:number}).port}),wss=new WebSocketServer({server});wss.on('connection',(socket,request)=>bridge.attach(socket,{authorization:request.headers.authorization,origin:request.headers.origin}));
 const created:string[]=[],inputs:unknown[]=[],commands:unknown[]=[],events=new Set<Function>();let sourceClosed=false;
 const source={state:{connected:true,epoch:randomUUID(),capabilities:{networkStream:true,feedbackProtocol:1,renderProtocol:2,styleProtocol:1,media:['mp4','mse']}},onEvent(fn:Function){events.add(fn);return()=>events.delete(fn);},async create(_owner:string,input:unknown,id:string){created.push(id);inputs.push(input);return{sourceId:id,value:{url:'about:blank'}};},async call(_owner:string,id:string,command:unknown){commands.push({id,command});return{};},async close(){sourceClosed=true;}};
 const native=startNativeBrowserConnection({source,configPath:join(dir,'native-browser.json'),retryMs:40});
 try{await expect.poll(()=>bridge.state.connected).toBe(true);const value=await bridge.create('phone-a',{viewport:{width:390,height:844}});expect(inputs).toEqual([{viewport:{width:390,height:844}}]);expect(created).toEqual([value.sourceId]);await bridge.call('phone-a',value.sourceId,{kind:'navigate',url:'https://fixture.test/'});await expect(bridge.call('phone-b',value.sourceId,{kind:'reload'})).rejects.toMatchObject({status:403});expect(commands).toHaveLength(1);
  for(const socket of wss.clients)socket.terminate();await expect.poll(()=>bridge.state.connected).toBe(false);await expect.poll(()=>bridge.state.connected).toBe(true);expect(created).toHaveLength(1);expect(commands).toHaveLength(1);expect(sourceClosed).toBe(false);await bridge.call('phone-a',value.sourceId,{kind:'resync'});expect(commands).toHaveLength(2);
 }finally{await native.close();bridge.dispose();for(const socket of wss.clients)socket.terminate();wss.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(dir,{recursive:true,force:true});}
},30000);

test('a malformed reconnect advertisement cannot escape the native transport event callback',async()=>{
 await promisify(execFile)(process.execPath,['scripts/prepare-desktop-browser.mjs'],{timeout:30000});
 const dir=await mkdtemp(join(tmpdir(),'native-browser-overflow-'));
 try{
  const {stdout}=await promisify(execFile)(process.execPath,['--import','tsx','tests/fixtures/native-browser-reconnect-capacity.mjs',dir],{timeout:15000});
  expect(JSON.parse(stdout.trim())).toMatchObject({recovered:true,created:1});
 }finally{await rm(dir,{recursive:true,force:true});}
},30000);
