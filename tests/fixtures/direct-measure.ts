import {readRemoteFile} from '../../src/client/remote-transport';
import {matchRemoteCall} from '../../src/shared/remote/registry';
/** Test-only sealed page. Uses the same authenticated facade as the App. */
import {apiGet,uploadAttachment,setAccessMode,setToken,getDirectController} from '../../src/client/api';
const start=document.querySelector<HTMLButtonElement>('#start')!,output=document.querySelector<HTMLTextAreaElement>('#output')!,status=document.querySelector<HTMLElement>('#status')!;
const hash=async(bytes:ArrayBuffer)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(value=>value.toString(16).padStart(2,'0')).join('');
start.addEventListener('click',async()=>{
 start.disabled=true;output.value='';const rows:unknown[]=[];
 try{
  setAccessMode('public');const controller=getDirectController();controller.setPreference('cloud');const bootstrap=await apiGet<{csrfToken:string}>('/api/bootstrap');setToken(bootstrap.csrfToken);
  for(const mode of ['cloud','direct'] as const){
   controller.setPreference(mode);
   if(mode==='direct'){status.textContent='正在建立直连；不会自动改用云端。';await new Promise<void>((resolve,reject)=>{const check=()=>{const state=controller.snapshot.state;if(state==='ready'){clearTimeout(timer);unsubscribe();resolve();}else if(state==='disconnected'||state==='unavailable'){clearTimeout(timer);unsubscribe();reject(Error(controller.snapshot.reason));}};const unsubscribe=controller.subscribe(check),timer=setTimeout(()=>{unsubscribe();reject(Error('直连协商超时。'));},20000);check();});}
   for(const mib of [1,5,20]){
    const bytes=new Uint8Array(mib*1024*1024);for(let n=0;n<bytes.length;n++)bytes[n]=n%251;
    const expected=await hash(bytes.buffer),file=new File([bytes],`合成-${mib}MiB.bin`,{type:'application/octet-stream'});
    status.textContent=`${mode} · ${mib} MiB：上传并回读校验…`;
    const uploadStart=performance.now(),attachment=await uploadAttachment(file),uploadMs=performance.now()-uploadStart;
    const downloadStart=performance.now(),download=await readRemoteFile(matchRemoteCall('GET',attachment.url)!),received=await new Response(download.stream).arrayBuffer(),downloadMs=performance.now()-downloadStart;
    const actual=await hash(received),stats=controller.snapshot.stats;
    if(actual!==expected||received.byteLength!==bytes.byteLength)throw Error('回读校验失败。');
    if(mode==='direct'&&(!stats?.localCandidateType||!stats.remoteCandidateType||[stats.localCandidateType,stats.remoteCandidateType].includes('relay')))throw Error('未取得非中继直连证据。');
    rows.push({transport:mode,bytes:bytes.length,uploadMs:Math.round(uploadMs),downloadMs:Math.round(downloadMs),sha256:actual,verified:true,...(mode==='direct'?{localCandidateType:stats?.localCandidateType,remoteCandidateType:stats?.remoteCandidateType}:{})});
   }
  }
  output.value=JSON.stringify({fixture:'synthetic full App',completedAt:new Date().toISOString(),userAgent:navigator.userAgent,timing:'Excludes synthetic generation and explicit test pre/post SHA comparison; includes production protocol hashing, durable host confirmation and snapshot preparation. Download ends at in-memory byte receipt, excludes OS Save. Test buffers at most 20 MiB; not a production memory bound.',rows},null,2);status.textContent='六轮完成。可复制下方摘要；不含令牌或地址。';
 }catch(error){status.textContent=error instanceof Error?error.message:'测量失败';output.value=JSON.stringify({complete:false,rows},null,2);}
 finally{start.disabled=false;}
});
