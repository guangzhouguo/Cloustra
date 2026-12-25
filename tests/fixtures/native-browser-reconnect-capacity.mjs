import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
import {prepareNativeBrowserBridge} from '../../src/server/native-browser/runtime.ts';
import {startNativeBrowserConnection} from '../../native/desktop/native-browser/connection.mjs';
import {DAILY_CHROME_LIMITS} from '../../src/shared/daily-chrome.ts';

const until=async predicate=>{for(let n=0;n<200;n++){if(predicate())return;await delay(20);}throw Error('Reconnect did not recover');};
const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
const bridge=await prepareNativeBrowserBridge({dataDir:process.argv[2],port:server.address().port}),wss=new WebSocketServer({server});
let attempts=0,listener,created=0;
wss.on('connection',(socket,request)=>{attempts++;bridge.attach(socket,{authorization:request.headers.authorization,origin:request.headers.origin});});
const source={state:{connected:true,epoch:randomUUID(),capabilities:{networkStream:true,feedbackProtocol:1,renderProtocol:2,styleProtocol:1,media:['mp4','mse']}},onEvent(fn){listener=fn;return()=>{listener=undefined;};},async create(_owner,_input,id){created++;return{sourceId:id,value:{url:'about:blank'}};},async call(){return{};}};
const native=startNativeBrowserConnection({source,configPath:join(process.argv[2],'native-browser.json'),retryMs:30});
try{
 await until(()=>bridge.state.connected);const parent=await bridge.create('fixture-owner');
 // Simulate a source reporting more IDs than the protocol can advertise.
 // A codec failure must be contained even when the upstream source is faulty.
 const children=Array.from({length:DAILY_CHROME_LIMITS.sources},()=>randomUUID());
 for(const childId of children)listener(parent.sourceId,{kind:'source.child',childId,actionId:randomUUID(),documentId:randomUUID(),proven:false});
 for(const socket of wss.clients)socket.terminate();
 await until(()=>attempts>=2);
 for(const childId of children)listener(childId,{kind:'source.closed'});
 await until(()=>attempts>=3&&bridge.state.connected);
 assert.equal(created,1);await bridge.call('fixture-owner',parent.sourceId,{kind:'resync'});
 console.log(JSON.stringify({recovered:true,created,attempts}));
}finally{
 await native.close();bridge.dispose();for(const socket of wss.clients)socket.terminate();wss.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
