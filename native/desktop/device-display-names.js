// These aliases belong to this client and account only. They are never host names or routing IDs.
window.deviceDisplayNames={
 key(state,id){const account=state.account;return account?.origin&&account.profile?.id?'cloustra:device-display-name:v1:'+JSON.stringify([account.origin,account.profile.id,id]):null;},
 save(state,id,value){
  if(!(state.devices||[]).some(d=>d.id===id&&d.available))return false;
  const key=this.key(state,id);if(!key||value!==null&&(typeof value!=='string'||!value.trim()||value.length>80))return false;
  try{if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value.trim());return true;}catch{return false;}
 },
 decorate(state,onAliases){
  const aliases=new Map();
  const device=d=>{
   if(!d||d.kind==='phone')return d;
   const key=this.key(state,d.id);let name;
   try{name=key&&localStorage.getItem(key);}catch{}
   if(!name||!name.trim()||name.length>80){
    if(state.language==='en'&&d.defaultName)return {...d,name:d.local?'This computer':'Computer'};
    return d;
   }
   aliases.set(d.id,name);
   return {...d,name,clientAlias:name};
  };
  const devices=(state.devices||[]).map(device),brain=devices.find(d=>d.id===state.brainId);
  onAliases?.({origin:state.account?.origin,accountId:state.account?.profile?.id,aliases:[...aliases]});
  return {...state,devices,selectedDevice:device(state.selectedDevice),connectionDevice:device(state.connectionDevice),brainLabel:brain?.name||state.brainLabel};
 }
};
