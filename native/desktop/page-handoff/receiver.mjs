const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const validId=value=>typeof value==='string'&&uuid.test(value);
const unavailable=()=>Error('目标设备暂时无法连接网页所属主机，原网页已保留。');

// A manually added URL, a remembered device or an expired login cannot authorize a reconnect.
export function receiverHostId(accounts,catalog,device){
 const data=accounts.data,owner=data?.account.id;
 if(!owner||catalog.accountId!==owner||!(data.session.expiresAt>Date.now())||
    !device?.available||device.target?.accountId!==owner||!validId(device.hostId))return;
 if(data.hosts.some(h=>h.id===device.hostId&&h.url===device.target.id))return device.hostId;
}

// Ask the receiver's own account directory for the source. No page, URL,
// remote credentials or change of active workspace is needed for this step.
export function createPageReceiver({accounts,local,scopes,refresh,acceptsPage}){
 const pending=new Map();
 return async request=>{
  const owner=accounts.data?.account.id,generation=accounts.generation;
  const {hostId,epoch}=request??{};
  if(!owner||!validId(hostId)||!validId(epoch)||Object.keys(request).length!==2||
     !Object.hasOwn(request,'hostId')||!Object.hasOwn(request,'epoch'))throw unavailable();
  const key=generation+':'+hostId+':'+epoch;
  if(pending.has(key))return pending.get(key);
  const channel=local.pageChannel,localEpoch=channel?.epoch;
  const check=()=>{
   if(accounts.generation!==generation||accounts.data?.account.id!==owner||
      !(accounts.data.session.expiresAt>Date.now())||local.mode!=='local'||
      !acceptsPage(local)||!channel?.ready||local.pageChannel!==channel||channel.epoch!==localEpoch)throw unavailable();
  };
  async function connect(){
   check();
   const directory=scopes(),here=directory.find(s=>s.local);
   if(!here?.hostId||here.hostId===hostId||!here.valid())throw unavailable();
   let matches=directory.filter(s=>!s.local&&s.hostId===hostId);
   if(!matches.length){
    await refresh();
    check();
    matches=scopes().filter(s=>!s.local&&s.hostId===hostId);
   }
   const [source]=matches;
   if(matches.length!==1||!here.valid()||!source.valid())throw unavailable();
   const context=await source.resolve();
   const remote=context.pageChannel;
   const verify=()=>{
    check();
    if(!here.valid()||!source.valid()||context.mode!=='connected'||
       context.target.id!==source.deviceId||context.target.accountId!==owner||
       !acceptsPage(context)||!remote||remote!==context.pageChannel)throw unavailable();
   };
   verify();
   await remote.ensureConnected(epoch);
   verify();
   if(!remote.ready||remote.epoch!==epoch)throw unavailable();
   return {connected:true};
  }
  const result=Promise.resolve().then(connect).catch(()=>{throw unavailable();}).finally(()=>pending.delete(key));
  pending.set(key,result);
  return result;
 };
}
