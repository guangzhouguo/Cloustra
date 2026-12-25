import {expect,it,vi} from 'vitest';
import {watchServiceConnection} from '../src/client/service-connection';
import {DirectController} from '../src/client/direct-controller';
it('keeps global service online over direct while HTTP sockets are blocked and discards stale cloud callbacks',async()=>{
 const window=new EventTarget(),document=Object.assign(new EventTarget(),{hidden:false});let socket:any;
 const createSocket=vi.fn(()=>socket={readyState:0,onopen:null,onmessage:null,onclose:null,onerror:null,close:vi.fn()});
 const peer={start:async()=>{},close:()=>{},requestRemote:async()=>({status:200,body:{}})} as any;
 const controller=new DirectController({scope:'global',createPeer:()=>peer});controller.setActive(true);
 const refresh=vi.fn(),connected=vi.fn(),events=vi.fn();let emit:(event:unknown)=>void=()=>{};
 const stop=watchServiceConnection({window,document,isOnline:()=>true,createSocket,refresh,onConnected:connected,onEvent:events,direct:controller,subscribeDirect:(listener:(event:unknown)=>void)=>{emit=listener;return()=>{};}} as any);
 socket.readyState=1;socket.onopen();const stale=socket.onmessage;controller.setPreference('direct');await Promise.resolve();await Promise.resolve();
 expect(socket.close).toHaveBeenCalledOnce();expect(connected).toHaveBeenLastCalledWith(true);expect(createSocket).toHaveBeenCalledOnce();
 stale({data:JSON.stringify({type:'state.changed'})});expect(events).not.toHaveBeenCalled();
 emit({type:'documents.changed'});expect(events).toHaveBeenLastCalledWith({type:'documents.changed'});
 document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));emit({type:'state.changed'});expect(events).toHaveBeenCalledTimes(1);
 stop();controller.dispose();
});
