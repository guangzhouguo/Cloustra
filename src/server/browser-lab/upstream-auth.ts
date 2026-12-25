const COOKIE_NAMES=['__Host-mirror-access','__Host-mirror-session'];
export function createUpstreamAuth(upstreamUrl:URL,password:string){
 let pending:Promise<string>|undefined;
 return {
  cookie():Promise<string>{
   return pending??= (async()=>{
    const response=await fetch(new URL('/gate',upstreamUrl),{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password}),redirect:'manual',signal:AbortSignal.timeout(5000)});
    await response.body?.cancel();if(![302,303].includes(response.status))throw Error('试验网关鉴权失败');
    const cookies=new Map<string,string>();
    for(const item of response.headers.getSetCookie()){const pair=item.split(';')[0],eq=pair.indexOf('=');const name=pair.slice(0,eq),value=pair.slice(eq+1);if(COOKIE_NAMES.includes(name)&&value&&!/[\r\n;]/.test(value))cookies.set(name,`${name}=${value}`);}
    if(!COOKIE_NAMES.every(name=>cookies.has(name)))throw Error('试验网关未返回完整授权');
    return COOKIE_NAMES.map(name=>cookies.get(name)!).join('; ');
   })().catch(error=>{pending=undefined;throw error;});
  },
  clear(){pending=undefined;},
 };
}
