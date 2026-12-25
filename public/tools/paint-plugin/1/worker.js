// Only the PS frame and its packaged public resources are served from this scope.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));

const root=new URL(self.registration.scope);
const computer=root.pathname.match(/^\/computers\/([a-f0-9-]{36})\//i)?.[1]??'local';
const policy=initializer=>`default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-${initializer}'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob:; object-src 'none'; frame-ancestors 'self'; base-uri 'none'`;
async function resource(account,version,name){
 const db=await new Promise((resolve,reject)=>{
  const request=indexedDB.open('cloustra-paint-install-v1',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('packages');
  request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
 });
 try{
  const record=await new Promise((resolve,reject)=>{
   const request=db.transaction('packages').objectStore('packages').get(computer+'/'+account);
   request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  });
  const blob=record?.version===version&&/^[A-Za-z0-9+/]{43}=$/.test(record.initializer)&&Object.hasOwn(record.files,name)&&record.files[name];
  if(!blob)return new Response(null,{status:404});
  return new Response(blob,{headers:{'Content-Type':blob.type,'Cache-Control':'no-store','Content-Security-Policy':policy(record.initializer),'X-Content-Type-Options':'nosniff','X-Frame-Options':'SAMEORIGIN'}});
 }finally{db.close();}
}
self.addEventListener('fetch',event=>{
 const url=new URL(event.request.url);
 if(event.request.method!=='GET'||url.origin!==root.origin||!url.pathname.startsWith(root.pathname))return;
 const path=url.pathname.slice(root.pathname.length);
 const match=/^(device|[a-f0-9-]{36})\/([\w.-]+)\/([\w.-]+)$/.exec(path);
 if(match)event.respondWith(resource(match[1],match[2],match[3]).catch(()=>new Response(null,{status:503})));
 else if(path!=='worker.js')event.respondWith(new Response(null,{status:404}));
});
