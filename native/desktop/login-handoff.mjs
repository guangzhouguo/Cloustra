export class LoginHandoff {
 constructor({tabs,getScope,clientId,request,open,onChange=()=>{}}){Object.assign(this,{tabs,getScope,clientId,request,open,onChange});this.entries=new Map();this.busy=false;}
 key(scope,id){return scope.deviceId+':'+(scope.context.id??'local')+':'+id;}
 current(){const tab=this.tabs.current();return [...this.entries.values()].find(value=>value.tab===tab);}
 assert(scope){const now=this.getScope();if(now.context!==scope.context||now.deviceId!==scope.deviceId||scope.context.outdated)throw Error('所选设备已变化，请重新打开登录交接。');}
 snapshot(){const value=this.current();return value?{id:value.id,state:value.state,error:value.error??'',busy:this.busy}:null;}
 async claim(scope,id){
  if(this.busy)throw Error('正在处理登录交接，请稍候');this.assert(scope);this.busy=true;this.onChange();
  try{
   const result=await this.request(scope,'api/browser/login/claim',{id,clientId:this.clientId});this.assert(scope);
   await scope.context.prepareWebsite?.();this.assert(scope);
   const previous=this.entries.get(this.key(scope,id));let tab=previous&&this.tabs.items.includes(previous.tab)?previous.tab:scope.context.mode==='local'?this.tabs.items.find(tab=>tab.id===result.pageId&&tab.context===scope.context):undefined;
   if(!tab)tab=await this.open('https://github.com/login',{...scope,newTab:true});else this.tabs.select(tab.id);
   tab.loginPending=true;tab.loginHandoffBar=true;tab.sensitive=true;this.entries.set(this.key(scope,id),{...result,scope,tab});
  }finally{this.busy=false;this.onChange();}
 }
 async perform(action){
  const value=this.current();if(!value||this.busy)throw Error('请先打开待处理的登录页面');this.assert(value.scope);this.busy=true;value.error='';this.onChange();
  try{
   if(action==='complete')await value.scope.context.flushWebsiteSession?.();this.assert(value.scope);
   const result=await this.request(value.scope,'api/browser/login/'+action,{id:value.id,clientId:this.clientId,lease:value.lease});this.assert(value.scope);Object.assign(value,result);
   if(['done','cancelled'].includes(result.state))value.tab.loginPending=false;
   if(action==='detach'){value.tab.loginHandoffBar=false;this.entries.delete(this.key(value.scope,value.id));}
   return result;
  }catch(error){value.error=error.message;throw error;}finally{this.busy=false;this.onChange();}
 }
 complete(){return this.perform('complete');}
}
