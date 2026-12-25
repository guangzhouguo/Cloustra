/* Pinned program asset. Private bytes arrive only through an owner-bound port. */
'use strict';
const scope = self.registration.scope;
const prefix = new URL(scope).pathname.replace(/\/tools\/direct-download\/1\/$/, '');
const computer = prefix.match(/^\/computers\/[a-f0-9-]{36}(?=\/|$)/i)?.[0] || '';
const preview = /^\/_developer-preview\/r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(prefix);
// A dedicated preview gateway serves the pinned UI at its public root without
// redirecting the browser. These are app entry points on the same origin;
// computer-scoped workers below still require their own computer path.
const ownerPaths = preview
 ? [prefix + '/', prefix + '/index.html', '/_developer-preview/', '/_developer-preview/index.html', '/', '/index.html']
 : [prefix + '/', prefix + '/index.html', computer + '/', computer + '/index.html'];
const transfers = new Map(), claims = new Map(), used = new Set();
const BLOCK = 65536, IDLE_MS = 30000;
function ownerAllowed(client) {
 if (!client || client.type !== 'window' || !['top-level', 'auxiliary'].includes(client.frameType)) return false;
 const url = new URL(client.url);
 return url.origin === new URL(scope).origin && ownerPaths.includes(url.pathname);
}
function bridgeAllowed(client) {return client?.type === 'window' && client.frameType === 'nested' && client.url === scope + 'bridge.html';}
function reject(port) {port?.postMessage({type:'error',message:'下载来源或状态不正确。'});port?.close();}
function stop(t, error) {
 if (t.stopped) return;
 t.stopped = true;transfers.delete(t.id);claims.delete(t.token);clearInterval(t.timer);
 if (error) {try {t.controller?.error(error);} catch {} }
 t.port.postMessage(error ? {type:'error',message:error.message} : {type:'complete'});
 t.port.close();t.resolvePull?.();
}
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('message', event => {
 const data = event.data, port = event.ports[0];
 if (data?.type === 'pulse') {
  const t=transfers.get(data.id);
  if (!t || event.source?.id !== t.owner || !ownerAllowed(event.source) || event.source.url !== t.ownerUrl) return;
  return; // An event, not data: deliberately does not update t.touched.
 }
 if (!data || !port) return;
 if (data.type === 'open') {
  if (!ownerAllowed(event.source) || data.scope !== scope || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.id) || used.has(data.id) || !Number.isSafeInteger(data.size) || data.size < 0 || typeof data.name !== 'string' || data.name.length > 255 || typeof data.mime !== 'string' || data.mime.length > 200 || !/^[\w.+-]+\/[\w.+-]+$/.test(data.mime)) {reject(port);return;}
  used.add(data.id);
  const name = Array.from(data.name.replace(/[\/\\\x00-\x1f\x7f"\u202a-\u202e\u2066-\u2069]/g, '_')).map(c => c.length === 1 && /[\ud800-\udfff]/.test(c) ? '_' : c).join('').replace(/^\.+/, '_') || 'download';
  const t = {id:data.id,owner:event.source.id,ownerUrl:event.source.url,port,name,mime:data.mime,size:data.size,received:0,credit:0,touched:Date.now(),stopped:false};
  transfers.set(t.id,t);
  // Never extend one message event for a multi-minute transfer: Chromium
  // can terminate an event after five minutes. The active owner sends short
  // pulse events; the stream retains its separate data inactivity deadline.
  t.timer = setInterval(async () => {
   const owner = await self.clients.get(t.owner), bridge = t.bridge && await self.clients.get(t.bridge);
   if (!ownerAllowed(owner) || owner.url !== t.ownerUrl || t.bridge && !bridgeAllowed(bridge) || Date.now()-t.touched > IDLE_MS) stop(t,Error('下载页面已关闭或传输超时。'));
  }, 5000);
  port.onmessageerror = () => stop(t,Error('下载消息无效。'));
  port.onmessage = message => {
   if (t.stopped) return;
   const value = message.data;
   if (value?.type === 'cancel') {stop(t,Error('下载已取消。'));return;}
   if (value?.type === 'end' && t.controller && t.credit && t.received === t.size) {t.controller.close();stop(t);return;}
   if (value?.type !== 'chunk' || !(value.bytes instanceof Uint8Array) || !t.credit || !value.bytes.byteLength || value.bytes.byteLength > t.credit || t.received + value.bytes.byteLength > t.size) {stop(t,Error('下载流超过接收窗口或长度不符。'));return;}
   t.credit = 0;t.received += value.bytes.byteLength;t.touched = Date.now();t.controller.enqueue(value.bytes);t.resolvePull?.();t.resolvePull = undefined;
  };
  port.start();port.postMessage({type:'ready',ownerId:t.owner});
 } else if (data.type === 'claim') {
  const t = transfers.get(data.id);
  if (!t || t.bridge || !bridgeAllowed(event.source) || data.ownerId !== t.owner) {reject(port);return;}
  t.bridge = event.source.id;t.bridgeUrl = event.source.url;t.touched = Date.now();
  t.token = Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
  claims.set(t.token,t);port.postMessage({type:'claimed',url:scope+'save/'+t.token});port.close();
 } else reject(port);
});
self.addEventListener('fetch', event => {
 if (!event.request.url.startsWith(scope+'save/')) return;
 event.respondWith((async () => {
  const token = event.request.url.slice((scope+'save/').length), t = claims.get(token);
  const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
  if (!t || t.started) return new Response('下载已失效。',{status:410,headers});
  // WebKit leaves clientId empty for a native iframe navigation. The freshly
  // issued 256-bit capability is known only to the already-bound bridge port.
  if (event.request.method !== 'GET' || event.request.mode !== 'navigate' || event.request.destination !== 'iframe' || event.request.referrer !== t.bridgeUrl || event.clientId && event.clientId !== t.bridge) return new Response('下载来源不正确。',{status:403,headers});
  claims.delete(token); // Atomic consumption, before any asynchronous client lookup.
  const bridge = await self.clients.get(t.bridge), owner = await self.clients.get(t.owner);
  if (t.stopped || !bridgeAllowed(bridge) || bridge.url !== t.bridgeUrl || !ownerAllowed(owner) || owner.url !== t.ownerUrl || Date.now()-t.touched > IDLE_MS) {stop(t,Error('下载页面已改变或传输超时。'));return new Response('下载来源不正确。',{status:403,headers});}
  t.started = true;t.touched = Date.now();
  const body = new ReadableStream({
   start(controller) {t.controller = controller;},
   pull() {
    if (t.stopped) return;
    t.credit = BLOCK;t.touched = Date.now();
    const ready = new Promise(resolve => t.resolvePull = resolve);
    t.port.postMessage({type:'pull',bytes:BLOCK});return ready;
   },
   cancel() {stop(t,Error('浏览器取消了下载。'));},
  },{highWaterMark:0});
  return new Response(body,{headers:{...headers,'Content-Type':t.mime,'Content-Length':String(t.size),'Content-Disposition':`attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(t.name).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())}`}});
 })());
});
