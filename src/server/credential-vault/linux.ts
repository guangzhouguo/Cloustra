import {z} from 'zod';
import {credentialRecord,credentialSummary,type CredentialNative,type CredentialRecord} from '../../shared/credential-vault.js';
import {LinuxSecretError,LinuxSecretStore} from './linux-secret.js';
import {linuxCredentialSsh} from './linux-ssh.js';
import {windowsCredentialApi as fixedCredentialApi} from './windows-api.js';

const summaries=z.array(credentialSummary).max(100);

export class LinuxCredentialVault implements CredentialNative {
 readonly storage='linux-secret-service' as const;
 private readonly store:LinuxSecretStore;
 constructor(dataDir:string) {this.store=new LinuxSecretStore(dataDir,'host');}

 async list(){
  const result=summaries.safeParse(await this.store.summaries());
  if(!result.success||new Set(result.data.map(r=>r.id)).size!==result.data.length)throw new LinuxSecretError();
  return result.data.map(r=>({...r,delegationOnly:true as const}));
 }
 async put(record:CredentialRecord) {
  // There are no legacy, unscoped Linux credentials. Even explicitly enabled
  // records must go through the signed operation approval path.
  const saved=credentialRecord.parse({...record,delegationOnly:true});
  await this.store.write(saved.id,JSON.stringify(saved));
 }
 async remove(id:string) {await this.store.remove(z.string().uuid().parse(id));}
 private async record(id:string) {
  const text=await this.store.read(z.string().uuid().parse(id));
  if(!text)throw Error('凭据不存在。');
  try{
   const value=credentialRecord.parse(JSON.parse(text));
   if(value.id!==id)throw Error();
   return value;
  }catch{throw new LinuxSecretError();}
 }
 async setEnabled(id:string,enabled:boolean) {
  await this.put({...await this.record(id),agentEnabled:enabled});
 }
 async api(id:string,operation:'github-issues'|'deepseek-models') {
  return fixedCredentialApi(await this.record(id),operation);
 }
 async ssh(id:string,command:string) {
  return linuxCredentialSsh(await this.record(id),command);
 }
}
