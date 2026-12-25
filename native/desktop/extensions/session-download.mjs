import {CRX_LIMIT,validateDownloadURL} from './archive.mjs';

// Chromium's fetch rejects manual redirects. ClientRequest lets us validate
// each CDN hop while retaining the selected website Session's proxy route.
export function sessionDownloadFetch(ses,request){
 return (url,options={})=>new Promise((resolve,reject)=>{
  if(typeof request!=='function'){reject(Error('扩展下载组件未就绪，请更新桌面客户端。'));return;}
  let req,settled=false,redirects=0;
  const cleanup=()=>options.signal?.removeEventListener('abort',aborted);
  const fail=error=>{if(settled)return;settled=true;cleanup();reject(error);req?.abort();};
  const aborted=()=>fail(options.signal.reason??Error('扩展下载已取消。'));
  if(options.signal?.aborted){aborted();return;}
  try{req=request({url:validateDownloadURL(url),method:'GET',session:ses,redirect:'manual',credentials:'omit',useSessionCookies:false});}
  catch(error){fail(error);return;}
  options.signal?.addEventListener('abort',aborted,{once:true});
  req.on('redirect',(_status,_method,target)=>{
   if(settled)return;
   try{validateDownloadURL(target);if(++redirects>5)throw Error('商店下载重定向过多。');req.followRedirect();}catch(error){fail(error);}
  });
  req.on('error',fail);req.on('abort',()=>fail(Error('扩展下载已取消。')));
  // Proxy authentication already belongs to this Session. Never prompt for
  // or send origin credentials to the public package endpoint.
  req.on('login',(_auth,callback)=>callback());
  req.on('response',response=>{
   if(settled)return;
   const headers=new Headers();for(const [key,value]of Object.entries(response.headers??{}))if(key.toLowerCase()!=='set-cookie')headers.set(key,Array.isArray(value)?value.join(', '):String(value));
   if(Number(headers.get('content-length'))>CRX_LIMIT){fail(Error('扩展安装包超过 40 MiB。'));return;}
   const chunks=[];let size=0;
   response.on('data',chunk=>{if(settled)return;if((size+=chunk.length)>CRX_LIMIT){fail(Error('扩展安装包超过 40 MiB。'));return;}chunks.push(Buffer.from(chunk));});
   response.on('error',fail);
   response.on('end',()=>{
    if(settled)return;
    try{const result=new Response([204,205,304].includes(response.statusCode)?null:Buffer.concat(chunks,size),{status:response.statusCode,headers});settled=true;cleanup();resolve(result);}catch(error){fail(error);}
   });
  });
  req.end();
 });
}
