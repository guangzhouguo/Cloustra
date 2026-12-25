// Registered hosts define the sections. A browser connection can help place
// a page, but cannot create a device or grant access to a different host.
export function indexPageDevices(scopes){
 const names=new Set();
 function unique(name){
  let result=name;
  for(let i=2;names.has(result);i++)result=name+' ('+i+')';
  names.add(result);
  return result;
 }
 const hosts=scopes.map(({key,name})=>({key,name:unique(name)}));
 const local=hosts[scopes.findIndex(s=>s.local)];
 const owners=new Map();
 function claim(ref,owner){
  if(!ref||!owner)return;
  if(!owners.has(ref))owners.set(ref,owner);
  else if(owners.get(ref)!==owner)owners.set(ref,null);
 }
 scopes.forEach(({devices,viewerId},i)=>{
  for(const p of devices){
   if(p.host)claim(p.ref,hosts[i]);
   else if(p.id===viewerId)claim(p.ref,local);
  }
 });
 return scopes.map(({devices,viewerId},i)=>{
  const host=hosts[i],peers=new Map(),connections=new Map(),online=new Map();
  for(const p of devices){
   const owner=p.host?host:(p.id===viewerId?local:undefined)??owners.get(p.ref);
   let peer=owner;
   if(!peer){
    // Unresolved connections remain visible under the host that listed them.
    // Missing references are distinct even when the displayed names coincide.
    peer=p.ref&&connections.get(p.ref);
    if(!peer){
     const name=unique(names.has(p.name)?p.name+' · 浏览器':p.name);
     peer={key:host.key,name,connectionName:p.name};
     if(p.ref)connections.set(p.ref,peer);
    }
   }
   peers.set(p.id,peer);
   if(!p.online)continue;
   const prior=online.get(peer);
   if(!prior||p.host||(!prior.host&&p.id===viewerId))online.set(peer,p);
  }
  function targets(sourceId,originId){
   const result=[];
   for(const [peer,p] of online){
    if(peer!==peers.get(sourceId)&&peer!==peers.get(originId))result.push({id:p.id,name:peer.name});
   }
   return result;
  }
  function destinations(sourceId,originId){
   const available=targets(sourceId,originId);
   // Account membership is useful for discovery, never a transfer address.
   // Only the page's own registry can supply a usable destination ID.
   for(const [j,device] of hosts.entries()){
    if(online.has(device)||device===peers.get(sourceId)||device===peers.get(originId))continue;
    const receiver=scopes[j].receiver;
    if(scopes[i].canConnect&&receiver&&owners.get(receiver.ref)===device&&!scopes[j].offline){
     // This is a local menu action, never an address for the transfer itself.
     available.push({id:receiver.action,name:device.name,connect:true});
    }else available.push({id:'',name:device.name,unavailable:scopes[j].offline?'offline':'disconnected'});
   }
   return available;
  }
  return {...host,peers,targets,destinations};
 });
}
