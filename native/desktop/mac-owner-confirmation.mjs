// The desktop is the only decision maker. Agent messages carry neither a
// decision nor a package path. No request is resumed after a desktop restart.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const reject=()=>{throw Error('本机确认请求无效或身份已变化。');};
function parse(command){
 if(!command||typeof command!=='object'||Array.isArray(command))return reject();
 const {type,requestId,sessionId,operation}=command;
 const create=type==='mac-auth-request';
 if(!create&&type!=='mac-auth-status')return reject();
 const keys=Object.keys(command).sort().join(',');
 if(keys!==(create?'operation,requestId,sessionId,type':'requestId,sessionId,type')||
    ![requestId,sessionId].every(v=>typeof v==='string'&&uuid.test(v))||
    (create&&operation!=='safe-storage'&&operation!=='install-package'))return reject();
 return {create,requestId,sessionId,operation};
}

export function createMacOwnerConfirmation({identity,stillRequested,confirm=async()=>false,choosePackage,openInstaller,checkStorage,now=Date.now}){
 const records=new Map(),recent=[];
 let active;
 function current(){
  try{
   const owner=identity();
   if(owner&&[owner.deviceId,owner.deviceName,owner.accountId].every(v=>typeof v==='string'&&v.trim())&&Number.isSafeInteger(owner.generation))
    return {deviceId:owner.deviceId,deviceName:owner.deviceName,accountId:owner.accountId,generation:owner.generation};
  }catch{/* Never propagate a native diagnostic. */}
  return null;
 }
 const matches=(record,owner)=>owner&&owner.deviceId===record.owner.deviceId&&owner.accountId===record.owner.accountId&&
  owner.generation===record.owner.generation&&owner.deviceName===record.owner.deviceName;
 const view=({requestId,operation,state})=>({requestId,operation,state});
 function finish(record,state){
  if(record.state!=='pending')return;
  record.state=state;
  clearTimeout(record.timer);
  if(state==='expired'||state==='unavailable'||state==='unconfirmed')record.controller.abort();
  delete record.timer;
  delete record.controller;
 }
 const expire=record=>finish(record,record.opening?'unconfirmed':'expired');
 function live(record,owner=current()){
  if(record.state!=='pending')return false;
  if(now()>=record.deadline)expire(record);
  else if(!matches(record,owner))finish(record,record.opening?'unconfirmed':'unavailable');
  return record.state==='pending';
 }
 async function requested(record){
  if(!live(record))return false;
  const {sessionId,requestId,operation}=record;
  const valid=await stillRequested({sessionId,requestId,operation});
  if(valid!==true)finish(record,'unavailable');
  return live(record);
 }
 async function perform(record){
  try{
   if(!live(record))return;
   const approved=await confirm({deviceName:record.owner.deviceName,sessionId:record.sessionId,
    operation:record.operation,signal:record.controller.signal});
   if(!live(record))return;
   if(approved!==true)return finish(record,'denied');
   if(!await requested(record))return;
   if(record.operation==='safe-storage'){
    checkStorage();
    if(live(record))finish(record,'storage-ready');
    return;
   }
   const path=await choosePackage();
   if(!live(record))return;
   if(!path)return finish(record,'denied');
   if(typeof path!=='string')return finish(record,'unavailable');
   if(!await requested(record))return;
   record.opening=true;
   await openInstaller(path);
   if(live(record))finish(record,'installer-opened');
  }catch{finish(record,record.opening?'unconfirmed':'unavailable');}
  finally{
   // A native file chooser may outlive the deadline. Keep it exclusive
   // until it actually closes, discarding any late selection.
   active=undefined;
  }
 }
 return async command=>{
  const {create,requestId,sessionId,operation}=parse(command);
  const owner=current();
  if(active)live(active,owner);
  if(!owner)return reject();
  // UUIDs are case-insensitive. Echo the wire spelling for the host's
  // correlation check, but never treat a case change as a new decision.
  const key=requestId.toLowerCase(),previous=records.get(key);
  if(previous){
   if(!matches(previous,owner)||previous.sessionId!==sessionId||create&&operation!==previous.operation)return reject();
   return {...view(previous),requestId};
  }
  // Keep consumed IDs for this desktop lifetime. Never evict one and
  // reopen a prompt on a delayed or duplicated request.
  if(!create||records.size>=4096)return reject();
  const at=now();
  while(recent.length&&at-recent[0]>=60000)recent.shift();
  const record={owner,requestId,sessionId,operation,state:'unavailable'};
  records.set(key,record);
  if(active||recent.length>=3||recent.length&&at-recent.at(-1)<5000)return view(record);
  recent.push(at);
  active=record;
  record.state='pending';
  record.controller=new AbortController();
  record.deadline=at+120000;
  record.timer=setTimeout(()=>expire(record),120000);
  record.timer.unref?.();
  const pending=view(record);
  queueMicrotask(()=>void perform(record));
  return pending;
 };
}
