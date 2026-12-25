/** The bridge accepts only inventory IDs. It never exposes credentials or arbitrary requests. */
export function nativeCollaborationURL(base,id,development=false){const url=new URL(development?'_developer-preview/office.html':'office.html',base);url.searchParams.set('collaborationFrame','1');url.searchParams.set('collaboration',id);return url.href;}
const hostId=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
// Local identity comes from the loopback backend, never from a cloud inventory row.
export function collaborationDirectory({localSetup,account,status,currentHostId}){
 const local=hostId.test(localSetup?.hostId??'')?{id:localSetup.hostId,name:localSetup.name||'本机',online:true,...(localSetup.platform?{platform:localSetup.platform}:{})}:null;
 if(!local&&!account)return null;
 const devices=(account?.hosts??[]).filter(row=>row.id!==local?.id).map(({id,name,online,platform})=>({id,name,online:status==='online'&&online,...(status!=='online'?{connectionState:'unknown'}:{}),...(platform?{platform}:{})}));
 // The local scope is only a UI identity. It is never passed as a cloud credential.
 return {accountId:account?.account.id??'local:'+local.id,brainId:account?.account.brainId??null,currentHostId:currentHostId??local?.id,localHostId:local?.id,devices:local?[local,...devices]:devices};
}
export class CollaborationAccess {
 constructor(options){this.o=options;}
 snapshot(){const state=this.o.directory();if(!state?.accountId)throw Error('请登录云舱帐号并连接设备。');return structuredClone(state);}
 refresh(){return this.refreshing??=Promise.resolve().then(()=>this.o.refresh()).finally(()=>{this.refreshing=null;});}
 async devices(){await this.o.refreshLocal?.();if(this.o.localId?.()){void this.refresh().catch(()=>{});}else await this.refresh();return this.snapshot();}
 async open(id,guard=()=>{},context){
  guard();await this.o.refreshLocal?.();guard();const local=!!id&&this.o.localId?.()===id;
  if(!local)await this.refresh();guard();
  const first=this.snapshot(),device=first.devices.find(d=>d.id===id);
  if(!device)throw Error('此设备不属于当前帐号。');if(!device.online)throw Error('远端连接暂不可用，恢复连接后再进入；本机仍可使用。');
  const capability=await this.o.probe(id);guard();const current=this.snapshot();
  if((local?this.o.localId()!==id:current.accountId!==first.accountId)||!current.devices.some(d=>d.id===id&&d.online))throw Error('设备授权或连接已改变，请重新选择。');
  if(capability?.capabilities?.collaboration!==1||capability?.capabilities?.history!==true)throw Error('目标设备需要更新协作楼组件。');
  guard();return await this.o.open(id,local?null:first.accountId,context)??true;
 }
}
export function trustedCollaborationCaller(event,tabs,home){
 if(event.senderFrame!==event.sender.mainFrame)return false;
 const tab=tabs.find(t=>t.view?.webContents===event.sender&&(t.home||t.gateway));if(!tab||tab.context?.outdated)return false;
 try{const expected=new URL(tab.home?home:tab.context.target.url),actual=new URL(event.senderFrame.url);return expected.origin===actual.origin&&expected.pathname===actual.pathname;}catch{return false;}
}
