export async function activeWorker(scope:URL,reuseActive=false):Promise<ServiceWorker> {
 if(!navigator.serviceWorker)throw Error('此浏览器不支持本地资源服务。');
 const script=new URL('worker.js',scope);
 if(reuseActive){
  const existing=await navigator.serviceWorker.getRegistration(scope.href);
  if(existing?.scope===scope.href&&existing.active?.scriptURL===script.href&&existing.active.state==='activated')return existing.active;
 }
 const registration=await navigator.serviceWorker.register(script,{scope:scope.href,updateViaCache:'none'});
 const worker=registration.active??registration.installing??registration.waiting;
 if(!worker)throw Error('本地资源服务未能启动。');
 if(worker.state==='activated')return worker;
 return new Promise((resolve,reject)=>{
  const check=()=>{if(worker.state==='activated'){cleanup();resolve(worker);}else if(worker.state==='redundant'){cleanup();reject(Error('本地资源服务启动失败。'));}};
  const timeout=setTimeout(()=>{cleanup();reject(Error('本地资源服务启动超时。'));},15000);
  const cleanup=()=>{clearTimeout(timeout);worker.removeEventListener('statechange',check);};worker.addEventListener('statechange',check);check();
 });
}
