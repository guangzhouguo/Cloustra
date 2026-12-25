import {NativeDirectBusinessPeer} from '../../../src/client/direct-business-peer';
import {createRemoteFile} from '../../../src/client/remote-file-reader';
import {saveRemoteFile} from '../../../src/client/direct-download';
import {cachedDownloadRange} from '../../../src/client/download-range-cache';
import {downloadManifestSchema} from '../../../src/shared/remote/transfers';
const state={ready:false,status:'connecting',bytes:0,ms:0,firstMs:0,error:'',ranges:false};
(window as any).rangeProbe=state;
const makePeer=()=>new NativeDirectBusinessPeer({signal:async(path,method,body)=>{const response=await fetch(path,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});if(!response.ok)throw Error('fixture signaling');return response.status===204?undefined:response.json();},onFailure:error=>{state.error=error.message;},onEvent:()=>{}});
let peer=makePeer();
(window as any).reconnect=async()=>{peer.close();peer=makePeer();await peer.start();};
void peer.start().then(()=>{state.ready=true;state.ranges=peer.capabilities?.downloadRanges===true;state.status='ready';},error=>{state.error=String(error);});
document.querySelector('#save')!.addEventListener('click',()=>void(async()=>{
 const signal=new AbortController().signal,start=performance.now();state.status='saving';state.bytes=state.firstMs=0;
 try{const response=await peer.transfer({kind:'download-open',call:{operation:'core.attachment',params:{id:'11111111-1111-4111-8111-111111111111'},query:{}}}),manifest=downloadManifestSchema.parse(response.body);
 const file=createRemoteFile(manifest,{read:(index,s)=>peer.readStream(manifest.id,index,s),...(state.ranges?{readRange:(index:number,s:AbortSignal)=>cachedDownloadRange(manifest,index,s,()=>peer.readStreamRange(manifest.id,index,s))}:{}),release:async()=>{await peer.transfer({kind:'transfer-release',id:manifest.id});}},{signal,onProgress:bytes=>{state.bytes=bytes;state.firstMs||=performance.now()-start;}});
 await saveRemoteFile(file,signal);state.ms=performance.now()-start;state.status='complete';}catch(error){state.status='failed';state.error=String(error);}
})());
