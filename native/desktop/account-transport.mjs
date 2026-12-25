import {Agent,request} from 'node:https';
import {getCACertificates} from 'node:tls';

const uuid='[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
const hostApi='/computers/'+uuid+'/api/';
const websitePasswords=new RegExp('^'+hostApi+'credentials/website-passwords$');
const modelSetup=new RegExp('^'+hostApi+'credentials/model-setup$');
const deviceList=new RegExp('^'+hostApi+'phone-devices$');
const deviceName=new RegExp('^'+hostApi+'(?:device-name|phone-devices/'+uuid+'/name)$');
const directTLS=()=>({proxyEnv:{},ca:[...getCACertificates('default'),...getCACertificates('system')]});
let passwordAgent;

function permitsAccountRequest(url,method,headers){
 if(url.pathname.startsWith('/api/account/'))return method==='GET'||method==='POST';
 // Host operations use a registered computer path on the same account gateway.
 if(new Headers(headers).get('origin')!==url.origin)return false;
 if(websitePasswords.test(url.pathname)||modelSetup.test(url.pathname))return method==='GET'||method==='POST';
 return (method==='GET'&&deviceList.test(url.pathname))||(method==='POST'&&deviceName.test(url.pathname));
}

// Account control traffic goes to the configured cloud, independently of a
// desktop website proxy. Keep TLS verification and the system trust store;
// never change global fetch, proxy environment, or other applications.
export async function accountFetch(value,options={}){
 const url=new URL(value),method=options.method??'GET';
 if(url.protocol!=='https:'||url.username||url.password||url.hash||url.search||!permitsAccountRequest(url,method,options.headers))throw Error('帐号请求地址无效');
 if(options.body!==undefined&&typeof options.body!=='string')throw Error('帐号请求格式无效');
 // Management can return every project and session for model assignment.
 const management=method==='POST'&&modelSetup.test(url.pathname)&&new Headers(options.headers).get('X-Cloustra-Model-Manage')==='1';
 const responseLimit=management?2*1024*1024:256*1024;
 const signal=options.signal??AbortSignal.timeout(15000);signal.throwIfAborted();
 // The HTTPS agent keys its pool by host, port and TLS settings. Reuse only
 // password connections, never headers or responses. A failed POST is not retried.
 const pooled=url.pathname==='/api/account/website-passwords'||websitePasswords.test(url.pathname);
 const agent=pooled?(passwordAgent??=new Agent({...directTLS(),keepAlive:true,
  maxSockets:4,maxTotalSockets:8,maxFreeSockets:2,timeout:5000,maxCachedSessions:0})):new Agent(directTLS());
 try{return await new Promise((resolve,reject)=>{
  const req=request(url,{method,headers:options.headers,agent,signal},res=>{
   const status=res.statusCode??502;
   if(status>=300&&status<400){res.destroy();reject(Error('帐号服务返回重定向，未转发登录凭据。'));return;}
   const parts=[];let bytes=0;
   res.on('error',reject);
   res.on('data',chunk=>{bytes+=chunk.length;if(bytes>responseLimit){res.destroy(Error('帐号响应过大'));return;}parts.push(chunk);});
   res.on('end',()=>{
    try{const headers=new Headers();for(let i=0;i<res.rawHeaders.length;i+=2)headers.append(res.rawHeaders[i],res.rawHeaders[i+1]);
     resolve(new Response([204,205,304].includes(status)?null:Buffer.concat(parts),{status,headers}));
    }catch(error){reject(error);}
   });
  });
  req.on('error',reject);req.end(options.body);
 });}finally{if(!pooled)agent.destroy();}
}
