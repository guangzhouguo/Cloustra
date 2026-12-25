// Only the local workbench may enroll. Keep the capability in this main
// process, outside the renderer and browser profiles. No password or command
// crosses the native session channel.
const expired=()=>Error('请在本机重新打开账号与密钥，核对 SSH 代用授权。');
const sameTarget=(a,b)=>a?.grantId===b?.grantId&&a?.reference.id===b?.reference.id&&a?.reference.revision===b?.reference.revision;
export function deviceSshPermissions({accounts,hostId,local,readStatus}){
 const active=new Map(),pending=new Map();
 let epoch=0;
 function clear(){epoch++;active.clear();pending.clear();}
 function principal(p){
  const data=accounts.data,host=hostId();
  if(!host||!data||!p||accounts.status!=='online'||p.generation!==accounts.generation||
     data.session.id!==p.session||!(data.session.expiresAt>Date.now())||
     p.binding.accountId!==data.account.id||p.binding.brainId!==data.account.brainId||
     !data.account.brainId||host===data.account.brainId||
     ![host,data.account.brainId].every(id=>data.hosts.some(h=>h.id===id)))return;
  return {accountId:data.account.id,brainId:data.account.brainId,hostId:host};
 }
 const same=(a,b)=>!!a&&!!b&&a.hostId===b.hostId&&a.brainId===b.brainId&&a.accountId===b.accountId;
 function valid(status,target){
  return status?.continuous===true&&status.paused===false&&Array.isArray(status.grants)&&
    status.grants.some(g=>sameTarget(g,target)&&(g.expiresAt===null||g.expiresAt>Date.now()));
 }
 function snapshot(p){
  const identity=principal(p);
  if(!identity)return;
  return [...active.values()].filter(g=>same(principal(g.owner),identity)).map(g=>g.target.grantId);
 }
 async function manage(p,input,focus){
  const identity=principal(p),stamp=epoch;
  const current=()=>{focus();if(stamp!==epoch||!same(identity,principal(p)))throw expired();};
  current();
  if(input.operation==='usage')return local({action:'usage',identity},current);
  if(input.operation==='status'){
   const leases=[...active.keys()];
   if(leases.length){
    const data=await local({action:'status',identity,leases},current);
    current();
    for(const lease of leases)if(!data.leases.includes(lease))active.delete(lease);
   }
   return snapshot(p);
  }
  const {target}=input;
  if(input.operation==='remove'){
   for(const [lease,g]of active)if(sameTarget(g.target,target)&&same(principal(g.owner),identity)){
    active.delete(lease);
    await local({action:'remove',identity,lease},current);
   }
   return snapshot(p);
  }
  if(input.operation==='begin'){
   if(input.metadata?.kind!=='ssh'||!valid(await readStatus(p),target))throw expired();
   current();
   const ch=await local({action:'begin',identity,target,metadata:input.metadata},current);
   current();
   pending.set(p.handle,{challengeId:ch.id,expiresAt:ch.expiresAt,target,identity});
   for(const [id,c] of pending)if(c.expiresAt<=Date.now())pending.delete(id);
   return ch;
  }
  const c=pending.get(p.handle);pending.delete(p.handle);
  if(input.operation!=='save'||!c||!same(c.identity,identity)||c.challengeId!==input.challengeId||
     !sameTarget(c.target,target)||c.expiresAt<=Date.now()||!valid(await readStatus(p),target))throw expired();
  current();
  const {lease}=await local({action:'save',identity,challengeId:c.challengeId,ciphertext:input.ciphertext},current);
  current();
  if(typeof lease!=='string'||!lease)throw expired();
  for(const [key,g] of active)if(!principal(g.owner)||g.target.reference.id===target.reference.id)active.delete(key);
  const owner={generation:p.generation,binding:p.binding,session:p.session};
  active.set(lease,{owner,target:c.target,identity});
  return snapshot(p);
 }
 async function check({identity,entries}){
  if(!Array.isArray(entries)||entries.length>40)return [];
  const rows=[];
  for(const {lease,target}of entries){
   const g=active.get(lease);
   if(g&&sameTarget(g.target,target)&&same(g.identity,identity)&&same(principal(g.owner),identity))rows.push({lease,g});
  }
  if(!rows.length)return [];
  const status=await readStatus(rows[0].g.owner),confirmed=[];
  for(const {lease,g}of rows){
   if(active.get(lease)!==g)continue;
   if(!same(principal(g.owner),identity)||!valid(status,g.target)){active.delete(lease);continue;}
   confirmed.push(lease);
  }
  return confirmed;
 }
 return {clear,available:p=>!!principal(p),check,manage};
}
