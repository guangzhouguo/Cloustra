import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';import {z} from 'zod';import {credentialRecord,credentialSummary,type CredentialRecord,type CredentialNative} from '../../shared/credential-vault.js';
export class MacCredentialVault implements CredentialNative {
 constructor(private executable=fileURLToPath(new URL('../../native/ButlerCredentialVault',import.meta.url))){}
 private async execute(action:'list'|'put'|'remove'|'agent'|'ssh'|'api',input:unknown):Promise<unknown>{
  if(process.platform!=='darwin')throw Error('此主机尚不支持系统凭据库。');
  return new Promise((resolve,reject)=>{
   const child=spawn(this.executable,[action],{stdio:['pipe','pipe','ignore'],timeout:action==='ssh'||action==='api'?25000:10000,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});const chunks:Buffer[]=[];let bytes=0,finished=false;const secret=Buffer.from(JSON.stringify(input));
   const finish=(value?:unknown)=>{if(finished)return;finished=true;secret.fill(0);for(const chunk of chunks)chunk.fill(0);if(value===undefined)reject(Error('主机钥匙串操作未完成，请在本机核对钥匙串访问；组件更新后可能需要重新保存。'));else resolve(value);};
   child.stdin.on('error',()=>{});child.stdin.end(secret,()=>secret.fill(0));child.stdout.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>256*1024){child.kill();finish();}else chunks.push(chunk);});child.once('error',()=>finish());child.once('close',code=>{if(code!==0)return finish();try{finish(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{finish();}});
  });
 }
 async list(){return z.object({records:z.array(credentialSummary).max(100)}).strict().parse(await this.execute('list',{})).records;}
 async ssh(id:string,command:string){return z.object({ok:z.boolean(),exitCode:z.number().int().nullable(),stdout:z.string().max(262144),stderr:z.string().max(262144),truncated:z.boolean(),uncertain:z.boolean()}).strict().parse(await this.execute('ssh',{id:z.string().uuid().parse(id),command}));}
 async api(id:string,operation:'github-issues'|'deepseek-models'){return z.object({ok:z.boolean(),status:z.number().int(),body:z.string().max(262144)}).strict().parse(await this.execute('api',{id:z.string().uuid().parse(id),operation}));}
 async setEnabled(id:string,enabled:boolean){z.object({updated:z.literal(true)}).strict().parse(await this.execute('agent',{id:z.string().uuid().parse(id),agentEnabled:z.boolean().parse(enabled)}));}
 async put(record:CredentialRecord){z.object({saved:z.literal(true)}).strict().parse(await this.execute('put',{record:credentialRecord.parse(record)}));}
 async remove(id:string){z.object({removed:z.literal(true)}).strict().parse(await this.execute('remove',{id:z.string().uuid().parse(id)}));}
}
