import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {statSync} from 'node:fs';
import {userInfo} from 'node:os';
import {z} from 'zod';
import {sudoAccount} from '../../shared/keyring-access.js';

const sudo='/usr/bin/sudo',systemctl='/usr/bin/systemctl';
// Even a syntactically valid service name can request a system shutdown.
export const linuxSudoRestartUnits=Object.freeze([
 'nginx.service','apache2.service','httpd.service','cron.service','crond.service','ssh.service','sshd.service',
]);
export const linuxSudoRequest=z.strictObject({
 operation:z.enum(['status','is-active','restart']),
 unit:z.string().max(255).regex(/^[A-Za-z0-9_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_][A-Za-z0-9_-]*)*\.service$/),
}).refine(({operation,unit})=>operation!=='restart'||linuxSudoRestartUnits.includes(unit),
 {path:['unit'],message:'此系统服务不在允许重启的清单内。'});
export type LinuxSudoRequest=z.infer<typeof linuxSudoRequest>;
export type LinuxSudoOperation=LinuxSudoRequest['operation'];
export interface LinuxSudoResult {ok:boolean;exitCode:number|null;reason?:'failed'|'timeout'|'unavailable'}

function trustedExecutable(path:string){
 const file=statSync(path);
 return file.isFile()&&file.uid===0&&!(file.mode&0o022)&&!!(file.mode&0o111)&&(path!==sudo||!!(file.mode&0o4000));
}

export function getLinuxSudoUsername():string {
 try{
  const uid=process.getuid?.();
  if(process.platform==='linux'&&uid&&process.geteuid?.()===uid){
   const user=userInfo();
   if(user.uid===uid&&sudoAccount.safeParse(user.username).success&&trustedExecutable(sudo)&&trustedExecutable(systemctl))
    return user.username;
  }
 }catch{/* Suppress host paths and account lookup diagnostics. */}
 throw Error('当前主机需要非 root 的 Linux 账号，并安装受信任的 sudo 和 systemctl。');
}

// Only the fixed systemctl invocation runs under sudo. The caller owns the
// decrypted buffer and erases it in finally. Never forward child output or errors.
export async function executeLinuxSudo(request:LinuxSudoRequest,password:Buffer,account:string,
 authorize:()=>Promise<void>):Promise<LinuxSudoResult>{
 const action=linuxSudoRequest.safeParse(request);
 if(!action.success||typeof authorize!=='function'||!Buffer.isBuffer(password)||!password.length||password.length>254
  ||password.includes(0)||password.includes(10)||password.includes(13))
  throw Error('无效的 Linux sudo 操作或凭据。');
 if(getLinuxSudoUsername()!==account)throw Error('当前 Linux 账号与授权账号不一致。');
 const {operation,unit}=action.data;
 // -k with a command ignores the timestamp and does not update it. %p is
 // the account whose password sudo requests, including rootpw/targetpw policy.
 const prompt='[cloustra-'+randomUUID()+':%p]';
 const expected=Buffer.from(prompt.replace('%p',account));
 try{
  return await new Promise<LinuxSudoResult>(resolve=>{
   const child=spawn(sudo,['-k','-S','-p',prompt,'--',systemctl,'--system','--no-pager','--no-ask-password','--quiet','--',operation,unit],{
    shell:false,detached:true,cwd:'/',env:{PATH:'/usr/bin:/bin',LANG:'C'},stdio:['pipe','ignore','pipe'],
   });
   let settled=false,prompted=false,sent:Buffer|undefined,size=0,matched=0;
   const timer=setTimeout(()=>finish({ok:false,exitCode:null,reason:'timeout'}),15000);
   function finish(result:LinuxSudoResult){
    if(settled)return;
    settled=true;
    clearTimeout(timer);
    sent?.fill(0);
    child.stdin.destroy();
    child.stderr.destroy();
    if(result.exitCode===null&&child.exitCode===null&&child.signalCode===null){
     // Give sudo a chance to forward termination to systemctl. A restart
     // already submitted to systemd cannot be assumed to have stopped.
     try{
      if(child.kill('SIGTERM')){
       const force=setTimeout(()=>{
        try{child.kill('SIGKILL');}catch{/* The command may have exited. */}
       },500).unref();
       child.once('exit',()=>clearTimeout(force));
      }
     }catch{/* An interrupted result stays uncertain. */}
    }
    resolve(result);
   }
   const fail=()=>finish({ok:false,exitCode:null,reason:'failed'});
   async function answer(){
    try{
     // Consent or the encrypted record can change while waiting for sudo.
     await authorize();
     if(settled)return;
     if(child.exitCode!==null||child.signalCode!==null||child.stdin.destroyed)return fail();
     sent=Buffer.alloc(password.length+1);
     password.copy(sent);
     sent[password.length]=10;
     child.stdin.end(sent,()=>sent?.fill(0));
    }catch{fail();}
   }
   child.on('error',()=>finish({ok:false,exitCode:null,reason:'unavailable'}));
   child.stdin.on('error',fail);
   child.stderr.on('error',fail);
   child.once('close',code=>{
    if(prompted&&!sent)return fail();
    finish(code===0?{ok:true,exitCode:0}:{ok:false,exitCode:code,reason:'failed'});
   });
   child.stderr.on('data',(chunk:Buffer)=>{
    try{
     if(settled)return;
     size+=chunk.length;
     if(size>16384)return fail();
     if(sent)return;
     if(prompted)return fail(); // The prompt changed while we checked.
     // No prompt means no write, including NOPASSWD. Match an entire line
     // after any sudo lecture, across arbitrary pipe chunk boundaries.
     for(const byte of chunk){
      if(byte===10)matched=0;
      else if(matched>=0)matched=byte===expected[matched]?matched+1:-1;
     }
     if(matched!==expected.length)return;
     prompted=true;
     void answer();
    }catch{fail();}
    finally{chunk.fill(0);}
   });
  });
 }catch{return {ok:false,exitCode:null,reason:'unavailable'};}
}
