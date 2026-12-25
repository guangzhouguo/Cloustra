import {createHash} from 'node:crypto';

// Cookie refresh emits a removal and insertion even when the credential has not
// changed. Reconcile the final jar instead of tearing down streams per event.
export async function watchCredentials(cookies,url,onChange){
 const relevant=cookie=>cookie.httpOnly&&cookie.secure&&/^(?:__Host-butler-(?:public|preview)(?:-|$)|__Host-cloustra-account$)/.test(cookie.name);
 const fingerprint=async()=>createHash('sha256').update(JSON.stringify((await cookies.get({url})).filter(relevant).map(c=>[c.name,c.domain,c.path,c.value]).sort())).digest('hex');
 let current=await fingerprint(),timer,closed=false,pending=Promise.resolve();
 const changed=(_event,cookie)=>{
  if(!/^(?:__Host-butler-(?:public|preview)(?:-|$)|__Host-cloustra-account$)/.test(cookie.name))return;
  clearTimeout(timer);timer=setTimeout(()=>{
   pending=pending.catch(()=>{}).then(async()=>{const next=await fingerprint();if(!closed&&next!==current){current=next;onChange();}});void pending.catch(()=>{});
  },50);
 };
 cookies.on('changed',changed);
 // Cover a jar change during initial asynchronous enumeration.
 changed(null,{name:'__Host-butler-public'});
 return ()=>{closed=true;clearTimeout(timer);cookies.removeListener('changed',changed);};
}
