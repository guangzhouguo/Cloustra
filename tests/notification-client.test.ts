import {it,expect,vi,beforeEach,afterEach} from 'vitest';
const fixture=vi.hoisted(()=>({calls:[] as any[]}));vi.mock('../src/client/api',()=>({apiNotifications:async(...args:any[])=>{fixture.calls.push(args);return {subscribed:true};},captureAccessCheck:()=>()=>{},getAccessSignal:()=>new AbortController().signal}));
beforeEach(()=>{vi.resetModules();fixture.calls=[];const storage=new Map();vi.stubGlobal('window',{location:new URL('https://fixture.invalid/computers/11111111-1111-4111-8111-111111111111/'),matchMedia:()=>({matches:true}),localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v)}});vi.stubGlobal('isSecureContext',true);});afterEach(()=>vi.unstubAllGlobals());
it('requires iPhone home-screen installation and never requests permission while only checking support',async()=>{const permission=vi.fn();vi.stubGlobal('Notification',{permission:'default',requestPermission:permission});vi.stubGlobal('navigator',{userAgent:'iPhone',serviceWorker:{},standalone:false});(window as any).matchMedia=()=>({matches:false});const client=await import('../src/client/notification-client');expect(client.notificationSupport().needsHomeScreen).toBe(true);expect(permission).not.toHaveBeenCalled();await expect(client.enablePhoneNotifications('fixture-key')).rejects.toThrow('主屏幕');expect(permission).not.toHaveBeenCalled();});
it('asks permission on the enable action, reuses the browser subscription and stores only the current computer scope',async()=>{
 const requestPermission=vi.fn(async()=> 'granted'),sub={toJSON:()=>({endpoint:'https://web.push.apple.com/fixture',keys:{p256dh:'fixture',auth:'fixture'}})},register=vi.fn(async(_url:string,_options:unknown)=>({active:{},pushManager:{getSubscription:async()=>sub}}));
 vi.stubGlobal('Notification',{permission:'default',requestPermission});vi.stubGlobal('PushManager',class{});vi.stubGlobal('navigator',{userAgent:'iPhone',standalone:true,serviceWorker:{register}});
 const client=await import('../src/client/notification-client');const first=client.notificationDeviceId();expect(client.notificationDeviceId()).toBe(first);await client.enablePhoneNotifications('fixture-key');expect(requestPermission).toHaveBeenCalledOnce();expect(register.mock.calls[0][0]).toBe('https://fixture.invalid/computers/11111111-1111-4111-8111-111111111111/notification-worker.js');expect(fixture.calls).toMatchObject([['subscribe',first,{basePath:'/computers/11111111-1111-4111-8111-111111111111'}]]);
});
it('does not register or subscribe when permission is denied',async()=>{const register=vi.fn();vi.stubGlobal('Notification',{permission:'denied',requestPermission:vi.fn()});vi.stubGlobal('PushManager',class{});vi.stubGlobal('navigator',{userAgent:'Chrome',serviceWorker:{register}});const client=await import('../src/client/notification-client');await expect(client.enablePhoneNotifications('fixture-key')).rejects.toThrow('通知权限');expect(register).not.toHaveBeenCalled();expect(fixture.calls).toEqual([]);});
it('accepts only a notification navigation for the current origin and computer and known source',async()=>{const {notificationTarget}=await import('../src/client/notification-client'),base='/computers/11111111-1111-4111-8111-111111111111/';expect(notificationTarget('https://fixture.invalid'+base+'?notificationSession=session-one&notificationSource=codex')).toEqual({sessionId:'session-one',source:'codex'});for(const url of ['https://other.invalid'+base+'?notificationSession=x&notificationSource=codex','https://fixture.invalid/computers/22222222-2222-4222-8222-222222222222/?notificationSession=x&notificationSource=codex','https://fixture.invalid'+base+'?notificationSession=x&notificationSource=unknown'])expect(notificationTarget(url)).toBeNull();});
it('routes Codex and UW session notifications to the Office without opening a retired assistant',async()=>{
 const {notificationDestination}=await import('../src/client/notification-client');
 expect(await notificationDestination({sessionId:'native-one',source:'codex'})).toEqual({app:'office',sessionId:'native-one'});
 expect(await notificationDestination({sessionId:'app-one',source:'discussion'})).toEqual({app:'office',sessionId:'app-one'});
 expect(await notificationDestination({sessionId:'native-one',source:'uw'})).toEqual({app:'office',sessionId:'native-one'});
 expect(await notificationDestination({sessionId:'source::1234567890abcdef',source:'zcode'})).toEqual({app:'zcode',threadId:'source::1234567890abcdef'});
 expect(await notificationDestination({sessionId:'notification-test',source:'test'})).toEqual({app:'butler',view:'settings'});
 expect(notificationDestination({sessionId:'personal-reminders',source:'personal'})).toEqual({app:'applications',page:'reminders'});
 expect(await notificationDestination({sessionId:'task-one',source:'butler'})).toEqual({app:'butler',view:'tasks',taskId:'task-one'});
 expect(fixture.calls).toEqual([]);
});

it('routes collaboration notifications to an exact task without a directory lookup or write',async()=>{const {notificationDestination}=await import('../src/client/notification-client');expect(await notificationDestination({source:'orchestration',sessionId:'code:11111111-1111-4111-8111-111111111111'})).toEqual({app:'multi-agent',task:{kind:'code',id:'11111111-1111-4111-8111-111111111111'}});expect(()=>notificationDestination({source:'orchestration',sessionId:'code:../escape'})).toThrow();});

it('accepts a warm or open request only from the scoped notification worker',async()=>{
 const events=new EventTarget(),open=vi.fn(),warm=vi.fn(),ack=vi.fn();
 vi.stubGlobal('navigator',{serviceWorker:events});vi.stubGlobal('location',window.location);
 const {listenToPhoneNotifications}=await import('../src/client/notification-client');
 const stop=listenToPhoneNotifications(open,warm),url=window.location.href+'?notificationSession=session-one&notificationSource=codex';
 function send(type:string,scriptURL:string){
  const event=new Event('message');Object.assign(event,{data:{type,url},source:{scriptURL},ports:[{postMessage:ack}]});events.dispatchEvent(event);
 }
 send('cloustra-notification-open',window.location.origin+'/notification-worker.js');
 expect(open).not.toHaveBeenCalled();expect(ack).not.toHaveBeenCalled();
 const script=window.location.href+'notification-worker.js';
 send('cloustra-notification-ready',script);expect(warm).toHaveBeenCalledWith('session-one');expect(open).not.toHaveBeenCalled();
 send('cloustra-notification-open',script);expect(open).toHaveBeenCalledWith({source:'codex',sessionId:'session-one'});expect(ack).toHaveBeenCalledWith('opened');
 stop();send('cloustra-notification-open',script);expect(open).toHaveBeenCalledTimes(1);
});

it.each(['antigravity','zcode-room'])('opens a %s push by workspace session ID on the same computer',async source=>{
 const {notificationTarget,notificationDestination}=await import('../src/client/notification-client');
 const sessionId=crypto.randomUUID(),url=new URL(window.location.href);
 url.searchParams.set('notificationSession',sessionId);
 url.searchParams.set('notificationSource',source);
 const target=notificationTarget(url.href);
 expect(target).toEqual({source,sessionId});
 expect(notificationDestination(target!)).toEqual({app:'office',sessionId});
 expect(fixture.calls).toEqual([]);
});
