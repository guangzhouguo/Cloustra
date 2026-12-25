/** Cache only bundled, content-hashed public fonts; never document bytes or authenticated API responses. */
export function isOfficeFontAsset(url:URL,origin:string):boolean {
  return url.origin===origin&&!url.search&&/\/assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(?:ttf|otf)$/.test(url.pathname);
}
export const cachedOfficeFont:typeof fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input),window.location.href);
  if(!isOfficeFontAsset(url,window.location.origin))throw Error('Font asset must be a bundled same-origin font.');
  const caller=init?.signal??(input instanceof Request?input.signal:undefined);
  caller?.throwIfAborted();
  const key=new URL('/__office-font-cache__/'+url.pathname.split('/').pop(),url.origin).href;
  let cache:Cache|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  const lookup=(async()=>{try{cache=await caches.open('butler-office-fonts-v1');return await cache.match(key);}catch{return undefined;}})();
  // WebKit storage can stall even when the network is healthy. Font caches are
  // optional: neither lookup nor writing a downloaded face may hold up the page.
  let cached:Response|undefined;
  try{cached=await Promise.race([lookup,new Promise<undefined>(done=>{timer=setTimeout(()=>done(undefined),250);})]);}
  finally{clearTimeout(timer);}
  caller?.throwIfAborted();if(cached)return cached;
  const timeout=AbortSignal.timeout(12000);
  const response=await fetch(url,{...init,credentials:'omit',signal:caller?AbortSignal.any([caller,timeout]):timeout});
  if(cache&&response.ok){
    const storage=cache,copy=response.clone();
    void (async()=>{
      const blob=await copy.blob();if(blob.size>2*1024*1024)return;
      await storage.put(key,new Response(blob,{status:200,headers:response.headers}));
      const keys=await storage.keys();for(const old of keys.slice(0,Math.max(0,keys.length-32)))await storage.delete(old);
    })().catch(()=>{/* The editor already owns the network response. */});
  }
  return response;
};
