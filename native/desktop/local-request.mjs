async function readBootstrap(session,home,signal){
 const boot=await session.fetch(new URL('api/bootstrap',home).href,{credentials:'include',cache:'no-store',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000)});
 if(!boot.ok)throw Object.assign(Error('本机后台尚未就绪'),{status:boot.status});
 const {csrfToken}=await boot.json();
 if(!csrfToken)throw Error('主机登录已变化，请重新连接。');
 return csrfToken;
}

export async function requestLocalJSON(session,home,path,body,{assertCurrent=()=>{},signal,cache,onDispatch}={}){
 assertCurrent();
 const csrf=body===undefined?undefined:await readBootstrap(session,home,signal);
 assertCurrent();
 // Main-process fetch has no document origin. Carry the bound host's origin,
 // just as the portal does, so cloud development entry CSRF checks still apply.
 onDispatch?.();
 const response=await session.fetch(new URL(path,home).href,{method:body===undefined?'GET':'POST',credentials:'include',redirect:'error',...(cache?{cache}:{}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000),headers:body===undefined?{}:{Origin:home.origin,'Content-Type':'application/json','X-Butler-Token':csrf},...(body===undefined?{}:{body:JSON.stringify(body)})});
 if(!response.ok){
  const detail=await response.json().catch(()=>null);assertCurrent();
  throw Object.assign(Error(detail?.error||'本机操作未完成'),{status:response.status,responseCode:typeof detail?.code==='string'?detail.code:undefined});
 }
 const value=response.status===204?undefined:await response.json();assertCurrent();return value;
}
