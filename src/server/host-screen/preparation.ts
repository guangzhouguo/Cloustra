import {spawn} from 'node:child_process';
import {existsSync,mkdtempSync,chmodSync,writeFileSync,readFileSync,statSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {z} from 'zod';
import type {LoginPreparationStatus} from '../../shared/host-screen.js';

export interface LoginPreparationNative {
 inspect():Promise<LoginPreparationStatus>;
 prepare():Promise<void>;
 permissions():Promise<void>;
}
const report=z.object({accessibility:z.boolean(),phase:z.enum(['available','permission-required','ready','unlocked','no-secure-field','unavailable'])}).strict();
export class MacLoginPreparation implements LoginPreparationNative {
 constructor(private executable:string){}
 async inspect():Promise<LoginPreparationStatus>{
  if(process.platform!=='darwin'||!existsSync(this.executable))return 'unavailable';
  try{return (await this.execute('status')).accessibility?'ready':'permission-required';}catch{return 'unavailable';}
 }
 async prepare(){
  const result=await this.execute('prepare');
  if(!result.accessibility||!['ready','unlocked','no-secure-field'].includes(result.phase))throw Error('登录界面准备未完成。');
 }
 async permissions(){await this.execute('permissions');}
 private async execute(action:'status'|'prepare'|'permissions'){
  const directory=mkdtempSync(join(tmpdir(),'butler-login-ipc-'));chmodSync(directory,0o700);
  const output=join(directory,'status.json');writeFileSync(output,'',{flag:'wx',mode:0o600});
  let child:ReturnType<typeof spawn>|undefined;
  try{
   const deadline=Date.now()+5000;
   child=spawn('/usr/bin/open',['-n','-g','-W',dirname(dirname(dirname(this.executable))),'--stdin','/dev/null','--stdout',output,'--stderr','/dev/null','--args',action],{stdio:'ignore',timeout:5000,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
   await new Promise<void>((resolve,reject)=>{child!.once('error',reject);child!.once('close',()=>resolve());});
   while(Date.now()<deadline){
    const length=statSync(output).size;if(length>1024)throw Error();
    if(length)try{return report.parse(JSON.parse(readFileSync(output,'utf8')));}catch{}
    await new Promise(resolve=>setTimeout(resolve,50));
   }
   throw Error();
  }catch{throw Error('登录界面准备组件不可用。');}
  finally{if(child&&child.exitCode===null&&!child.killed)child.kill();rmSync(directory,{recursive:true,force:true});}
 }
}
