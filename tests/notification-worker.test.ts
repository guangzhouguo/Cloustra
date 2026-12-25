import {it,expect} from 'vitest';import {readFileSync} from 'node:fs';import {runInNewContext} from 'node:vm';
function fixture(clients:object[]=[]){const events=new Map<string,Function>(),shown:any[]=[],opened:string[]=[],scope='https://fixture.invalid/computers/11111111-1111-4111-8111-111111111111/';const self={registration:{scope,showNotification:async(...args:any[])=>{shown.push(args);}},skipWaiting:async()=>{},clients:{matchAll:async()=>clients,openWindow:async(url:string)=>{opened.push(url);}},addEventListener:(name:string,listener:Function)=>events.set(name,listener)};runInNewContext(readFileSync('public/notification-worker.js','utf8'),{self,URL,MessageChannel,setTimeout,clearTimeout});return {events,shown,opened,scope};}
it('shows each push visibly without adding a fetch cache or exposing arbitrary payload fields',async()=>{const f=fixture();let work:Promise<unknown>|undefined;f.events.get('push')!({data:{json:()=>({version:1,id:'fixture',title:'云舱',body:'本轮完成',url:f.scope+'?notificationSession=one&notificationSource=codex',secret:'must not surface'})},waitUntil:(p:Promise<unknown>)=>work=p});await work;expect(f.shown).toHaveLength(1);expect(f.shown[0][1]).toMatchObject({body:'本轮完成',tag:'butler-fixture',renotify:false});expect(JSON.stringify(f.shown)).not.toContain('must not surface');expect(f.events.has('fetch')).toBe(false);});
it('uses a safe visible fallback for malformed push and restricts click navigation to this computer',async()=>{const f=fixture();let work:Promise<unknown>|undefined;f.events.get('push')!({data:{json:()=>{throw Error('bad');}},waitUntil:(p:Promise<unknown>)=>work=p});await work;expect(f.shown).toHaveLength(1);for(const url of ['https://evil.invalid/','https://fixture.invalid/computers/22222222-2222-4222-8222-222222222222/']){f.events.get('notificationclick')!({notification:{data:{url},close(){}},waitUntil:(p:Promise<unknown>)=>work=p});await work;}expect(f.opened).toEqual([f.scope,f.scope]);});

it('warms the notified reply and opens it in the existing workspace without reloading',async()=>{
 const scope='https://fixture.invalid/computers/11111111-1111-4111-8111-111111111111/';
 const url=scope+'?notificationSession=one&notificationSource=codex';
 const seen:string[]=[],focus=async()=>{seen.push('focused');};
 const workspace={url:scope+'?town=1',focus,postMessage:(message:{type:string;url:string},ports?:MessagePort[])=>{
  expect(message.url).toBe(url);seen.push(message.type);if(ports){ports[0].postMessage('opened');ports[0].close();}
 },navigate:async()=>{throw Error('should keep mounted workspace');}};
 const f=fixture([{...workspace,url:scope+'?officeSession=private',postMessage:()=>{throw Error('wrong recipient');}},workspace]);
 let work:Promise<unknown>|undefined;const waitUntil=(p:Promise<unknown>)=>{work=p;};
 f.events.get('push')!({data:{json:()=>({version:1,id:'reply',body:'本轮完成',url})},waitUntil});await work;
 f.events.get('notificationclick')!({notification:{data:{url},close(){}},waitUntil});await work;
 expect(seen).toEqual(['cloustra-notification-ready','focused','cloustra-notification-open']);expect(f.opened).toEqual([]);
});

it('navigates an older window when it cannot accept in-place notification routing',async()=>{
 const f=fixture([{url:'https://fixture.invalid/computers/11111111-1111-4111-8111-111111111111/',navigate:async(url:string)=>({focus:()=>{navigated=url;}})}]);
 let work:Promise<unknown>|undefined,navigated='';
 const url=f.scope+'?notificationSession=one&notificationSource=codex';
 f.events.get('notificationclick')!({notification:{data:{url},close(){}},waitUntil:(p:Promise<unknown>)=>{work=p;}});await work;
 expect(navigated).toBe(url);expect(f.opened).toEqual([]);
});
