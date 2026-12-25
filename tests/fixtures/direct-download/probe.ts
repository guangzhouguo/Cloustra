import {digestFile} from '../../../src/client/file-digest';
import {saveRemoteFile} from '../../../src/client/direct-download';
import {createRemoteFile} from '../../../src/client/remote-file-reader';
import {sha256} from '@noble/hashes/sha2.js';
const hex=(value:Uint8Array)=>Array.from(value,b=>b.toString(16).padStart(2,'0')).join('');
const block=Uint8Array.from({length:65536},(_,i)=>i%251);
const state={status:'ready',bytes:0,released:0,releaseStarted:0,maxBlockBytes:0,mainControlled:!!navigator.serviceWorker.controller,sha256:'',size:0};
(window as any).probe=state;
let abort:AbortController;
async function run(size:number){
 (window as any).savedVerification=undefined;document.querySelector('#verified')!.textContent='';(document.querySelector('#saved') as HTMLInputElement).value='';
 abort=new AbortController();(window as any).probeSignal=abort.signal;Object.assign(state,{status:'preparing',bytes:0,released:0,releaseStarted:0,maxBlockBytes:0,size});
 state.sha256=size===104857600?'6928f6813359a1829125d59916ec425ead3075561d0e58737c4f38468d1738b8':'8ad3a7480403a5e8aa2f72786a77dfca7447d64934099b788135fe133a5e648a';
 const file=createRemoteFile({id:crypto.randomUUID(),name:'中文合成下载🙂.bin',mime:'application/octet-stream',size,version:state.sha256,sha256:state.sha256,blockBytes:65536},{read:async(index,signal)=>{if((window as any).probeDelayMs)await new Promise(r=>setTimeout(r,(window as any).probeDelayMs));signal.throwIfAborted();const bytes=block.slice(0,Math.min(65536,size-index*65536));state.bytes+=bytes.length;state.maxBlockBytes=Math.max(state.maxBlockBytes,bytes.length);return {index,offset:index*65536,bytes,sha256:hex(sha256(bytes))};},release:async()=>{state.releaseStarted++;await (window as any).probeRelease;state.released++;}},{signal:abort.signal});
 (window as any).probeStream=file.stream;
 try{state.status='saving';await saveRemoteFile(file,abort.signal);state.status='complete';}catch(error){state.status='error: '+(error as Error).message;}render();
}
function render(){document.querySelector('pre')!.textContent=JSON.stringify(state,null,2);}
document.querySelector('#large')!.addEventListener('click',()=>void run((window as any).probeSize??100*1024*1024));
document.querySelector('#small')!.addEventListener('click',()=>void run(120001));
document.querySelector('#cancel')!.addEventListener('click',()=>abort?.abort());
setInterval(render,500);render();

document.querySelector('#saved')!.addEventListener('change',async event=>{
 const file=(event.target as HTMLInputElement).files?.[0];if(!file)return;const output=document.querySelector('#verified')!;(window as any).savedVerification=undefined;output.textContent='正在分块校验保存后的文件…';
 const digest=await digestFile(file,new AbortController().signal);const result={verified:file.size===state.size&&digest===state.sha256&&file.name==='中文合成下载🙂.bin',name:file.name,bytes:file.size,sha256:digest,userAgent:navigator.userAgent};output.textContent=JSON.stringify(result);(window as any).savedVerification=result;
});
