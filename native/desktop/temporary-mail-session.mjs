import {randomUUID} from 'node:crypto';

// Keep the synchronizer's revision ordering while restricting what can reach
// the temporary browser profile in either direction. An external link opened
// from a message must not acquire or change an unrelated host website login.
function mailCookieStore(store){
 const mail=domain=>/(?:^|\.)(?:google\.com|qq\.com|foxmail\.com)$/i.test(domain);
 const listeners=new Map();
 return {
  async get(filter){return (await store.get(filter)).filter(c=>mail(c.domain));},
  async set(options){if(mail(new URL(options.url).hostname))await store.set(options);},
  on(event,fn){
   const changed=(e,c,...args)=>{if(mail(c.domain))fn(e,c,...args);};
   listeners.set(fn,changed);store.on(event,changed);
  },
  removeListener(event,fn){const cb=listeners.get(fn);if(cb)store.removeListener(event,cb);listeners.delete(fn);},
 };
}

// One lazy, non-persistent Chromium partition per connected device context.
// The network proxy belongs to that context; this profile never owns it.
export function temporaryMailSession({session,proxy,installProxy,startSync,connection,configure,capture,record,pending,available}){
 let initializing,profile,sync,unregister,closed=false;
 const ready=()=>!closed&&available()&&!!sync?.ready;
 const finish=details=>pending.delete('mail:'+details.id);
 async function initialize(){
  const temp=session.fromPartition('cloustra-mail-'+randomUUID(),{cache:false});
  if(temp.isPersistent())throw Error('Persistent mailbox session refused');
  unregister=await installProxy(temp,proxy);
  profile=temp;
  if(closed)return;
  configure(temp);
  temp.on('will-download',capture);
  temp.webRequest.onBeforeRequest((details,callback)=>{
   // Applies to service workers too. Never park requests through a reconnect.
   if(!ready()){callback({cancel:true});return;}
   record(details);pending.add('mail:'+details.id);callback({cancel:false});
  });
  temp.webRequest.onCompleted(finish);temp.webRequest.onErrorOccurred(finish);
  sync=startSync({cookies:mailCookieStore(temp.cookies),connection});
 }
 return {
  get session(){return profile;},
  get ready(){return ready();},
  async prepare(){
   if(closed||!available())throw Error('Mailbox context unavailable');
   await (initializing??=initialize());
   if(closed||!available())throw Error('Mailbox context changed');
   await sync.prepare();
  },
  reconnect(){sync?.reconnect();void profile?.closeAllConnections().catch(()=>{});},
  disconnect(){return profile?.closeAllConnections();},
  async close(){
   closed=true;
   await initializing?.catch(()=>{});
   if(!profile)return;
   profile.removeListener('will-download',capture);unregister();
   await Promise.allSettled([sync?.close(),profile.closeAllConnections()]);
   await profile.clearStorageData();
  },
 };
}
