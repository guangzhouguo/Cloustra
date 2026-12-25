import {EventEmitter} from 'node:events';
import {expect,it,vi} from 'vitest';
import WebSocket from 'ws';
import {nativeProxyChannel} from './codex-native-proxy.mjs';
import {NativeThreadRouting} from './codex-native-routing.mjs';

it.each(['account/read','mcpServerStatus/list','model/list','config/read','plugin/list'])('delivers the original slow desktop %s result exactly once',async method=>{
  vi.useFakeTimers();
  const upstream=new EventEmitter(),sent=[],received=[];
  upstream.readyState=WebSocket.OPEN;
  upstream.send=line=>sent.push(JSON.parse(line));
  upstream.terminate=()=>{};
  const channel=nativeProxyChannel({upstream,routing:new NativeThreadRouting({directory:'.'}),desktop:true,output:line=>received.push(JSON.parse(line))});
  try{
    const input=channel.input(JSON.stringify({id:18,method,params:{}}));
    await vi.advanceTimersByTimeAsync(65000);
    expect(received).toEqual([]);
    const result={data:[]};
    upstream.emit('message',Buffer.from(JSON.stringify({id:sent[0].id,result})));
    await input;
    expect(received).toEqual([{id:18,result}]);
  }finally{channel.close();vi.useRealTimers();}
});

it('preserves a native startup error and a desktop string request ID',async()=>{
  const upstream=new EventEmitter(),received=[];
  upstream.readyState=WebSocket.OPEN;
  upstream.terminate=()=>{};
  const error={code:-32000,message:'Native account unavailable',data:{retryable:true}};
  upstream.send=line=>queueMicrotask(()=>upstream.emit('message',JSON.stringify({id:JSON.parse(line).id,error})));
  const channel=nativeProxyChannel({upstream,routing:new NativeThreadRouting({directory:'.'}),desktop:true,output:line=>received.push(JSON.parse(line))});
  try{
    await channel.input(JSON.stringify({id:'cloustra-desktop:auth',method:'account/read',params:{refreshToken:false}}));
    await Promise.resolve();
    expect(received).toEqual([{id:'cloustra-desktop:auth',error}]);
  }finally{channel.close();}
});
