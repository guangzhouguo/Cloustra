import {NativeDirectBusinessPeer} from '../../src/client/direct-business-peer';
declare const window:Window&{butlerDirect:{signal(path:string,method:string,body?:unknown):Promise<unknown>;result(id:number,error?:string):void;packet(bytes:Uint8Array):void;state(value:unknown):void;commands(fn:(request:{id:number;type:string;bytes?:Uint8Array;accountAuthorization?:boolean})=>void):void}};
let peer:NativeDirectBusinessPeer|undefined;
window.butlerDirect.commands(request=>{void(async()=>{
 try{
  if(request.type==='start'){
   peer?.close();peer=new NativeDirectBusinessPeer({accountAuthorization:request.accountAuthorization===true,nativeNetwork:true,signal:(path,method,body)=>window.butlerDirect.signal(path,method,body),onFailure:error=>window.butlerDirect.state({type:'failed',message:error.message}),onAvailability:available=>window.butlerDirect.state({type:'availability',available}),onEvent:()=>{},onNativePacket:bytes=>window.butlerDirect.packet(bytes)});
   await peer.start();window.butlerDirect.state({type:'ready',stats:peer.stats});
  }else if(request.type==='send'){if(!request.bytes)throw Error('Missing bytes');await peer?.sendNative(request.bytes);}
  else if(request.type==='stop'){peer?.close();peer=undefined;}
  else throw Error('Unknown transport command');
  window.butlerDirect.result(request.id);
 }catch(error){window.butlerDirect.result(request.id,error instanceof Error?error.message:'直连不可用');}
})();});
