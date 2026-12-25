import {setAccessMode,setToken} from '../../../src/client/api';
import {readRemoteFile} from '../../../src/client/remote-transport';
import {saveRemoteFile} from '../../../src/client/direct-download';
setAccessMode('local');setToken('fixture');
const state={status:'ready',bytes:0,error:'',ms:0};(window as any).rangeProbe=state;
document.querySelector('#save')!.addEventListener('click',()=>void(async()=>{
 const signal=new AbortController().signal,start=performance.now();state.status='saving';state.bytes=0;
 try{const file=await readRemoteFile({operation:'core.attachment',params:{id:'11111111-1111-4111-8111-111111111111'},query:{}},{signal,retainDownload:true,onProgress:bytes=>{state.bytes=bytes;}});await saveRemoteFile(file,signal);state.ms=performance.now()-start;state.status='complete';}catch(error){state.status='failed';state.error=String(error);}
})());

const call={operation:'core.attachment',params:{id:'11111111-1111-4111-8111-111111111111'},query:{}};
let held:Awaited<ReturnType<typeof readRemoteFile>>;
(window as any).holdDownload=async()=>{held=await readRemoteFile(call,{retainDownload:true});return held.name;};
(window as any).readHeld=async()=>{const reader=held.stream.getReader();const result=await reader.read();await reader.cancel();return result.value?.length;};
(window as any).cancelHeld=()=>held.cancel();
