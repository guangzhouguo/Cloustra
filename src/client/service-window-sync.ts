export interface ServiceIdentity {app:'mac-butler';mode:'local';instanceId:string;clientBuild:string|null}
export type WindowSyncStatus='current'|'offline'|'update';
export class ServiceWindowSync {
  private instance:string|null=null;
  private failures=0;
  private touched=false;
  private stopped=false;
  constructor(private build:string,private reload:()=>void,private alreadyReloaded:(key:string)=>boolean=()=>false){}
  /** Conservative session latch also covers hidden drafts, attachments and iframe editors. */
  interact(){this.touched=true;}
  fail():WindowSyncStatus {return ++this.failures>=2?'offline':'current';}
  observe(value:ServiceIdentity,visible:boolean):WindowSyncStatus {
    this.failures=0;
    if(!this.instance)this.instance=value.instanceId;
    const changed=value.instanceId!==this.instance||!!value.clientBuild&&value.clientBuild!==this.build;
    if(!changed)return 'current';
    if(!this.stopped&&!this.touched&&visible&&value.clientBuild){
      this.stopped=true;
      if(!this.alreadyReloaded(`${value.instanceId}:${value.clientBuild}`))this.reload();
    }
    return 'update';
  }
}
export function validServiceIdentity(value:unknown):value is ServiceIdentity {
  if(!value||typeof value!=='object')return false;
  const v=value as Partial<ServiceIdentity>,id=/^[a-f0-9-]{36}$/i;
  return v.app==='mac-butler'&&v.mode==='local'&&typeof v.instanceId==='string'&&id.test(v.instanceId)&&(v.clientBuild===null||typeof v.clientBuild==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(v.clientBuild));
}
