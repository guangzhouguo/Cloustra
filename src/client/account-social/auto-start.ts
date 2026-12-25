import type {AccountAccess} from '../../shared/accounts';
import {socialFetch} from './client';
import {InboxClient} from './inbox';

type SignIn=Pick<AccountAccess,'account'|'session'|'csrfToken'|'inboxStart'>;
const attempts=new Map<string,Promise<void>>();
const fingerprint=/^[A-Za-z0-9_-]{43}$/;

// Login only registers a public key or finishes wraps for already-sent messages.
// No chat history, read marks, background sockets or private keys leave the vault.
export function startInbox(state:SignIn):Promise<void>{
 const {account,session,csrfToken,inboxStart}=state;
 if(!account||account.activation==='pending'||!session?.id||!csrfToken||!inboxStart||
    (inboxStart!=='enroll'&&!fingerprint.test(inboxStart)))return Promise.resolve();
 const name=[account.id,session.id,inboxStart].join('/');
 const active=attempts.get(name);
 if(active)return active;
 const task=(async()=>{
  const client=new InboxClient(account.id);
  try{await client.start(inboxStart,csrfToken);}
  finally{client.close();}
 })().finally(()=>attempts.delete(name));
 attempts.set(name,task);
 return task;
}

// The desktop uses a short-lived, sandboxed page in the same social partition.
if(typeof location!=='undefined'&&location.pathname==='/social/assets/inbox-start-v2.html'){
 void socialFetch<SignIn>('/api/account/session').then(startInbox).then(
  ()=>{document.title='inbox-ready';},()=>{document.title='inbox-retry';});
}
