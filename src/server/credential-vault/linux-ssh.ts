import {execFile,execFileSync} from 'node:child_process';
import {closeSync,constants,fstatSync,mkdtempSync,openSync,rmSync,writeFileSync,writeSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {CredentialRecord,SshResult} from '../../shared/credential-vault.js';

// Match the macOS helper's one-use password pipe. Only the static askpass
// script is a regular file. An unused password disappears on close even if SSH
// never connects. Reject host verification prompts and disable all fallbacks.
const askpass=`#!/bin/sh
case "$1" in *[Pp]assword:*) ;; *) exit 1;; esac
/bin/mkdir "$CLOUSTRA_SSH_PRIVATE/used" 2>/dev/null || exit 1
IFS= read -r secret < "$CLOUSTRA_SSH_PRIVATE/password.pipe" || exit 1
printf '%s' "$secret"
`;

export async function linuxCredentialSsh(record:CredentialRecord,command:string):Promise<SshResult>{
 if(process.platform!=='linux')throw Error('此主机不支持 Linux SSH。');
 return posixCredentialSsh(record,command);
}

// Personal records on macOS use the same one-shot transport without Keychain.
export async function posixCredentialSsh(record:CredentialRecord,command:string):Promise<SshResult>{
 if((process.platform!=='linux'&&process.platform!=='darwin')||record.kind!=='ssh'||!record.agentEnabled||!command||command.length>8192||command.includes('\0'))throw Error('此凭据未允许当前 SSH 操作。');
 const directory=mkdtempSync(resolve(tmpdir(),'cloustra-ssh-'));
 const fifo=join(directory,'password.pipe'),script=join(directory,'askpass');
 let fd:number|undefined;
 const input=Buffer.from(record.password+'\n');
 try{
  execFileSync('/usr/bin/mkfifo',['-m','600',fifo],{env:{},stdio:'ignore',timeout:2000});
  fd=openSync(fifo,constants.O_RDWR|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  if(!fstatSync(fd).isFIFO()||writeSync(fd,input)!==input.length)throw Error();
  input.fill(0);
  writeFileSync(script,askpass,{mode:0o700,flag:'wx'});
  const env={PATH:'/usr/bin:/bin',HOME:homedir(),LC_ALL:'C',DISPLAY:'cloustra:0',SSH_ASKPASS:script,SSH_ASKPASS_REQUIRE:'force',CLOUSTRA_SSH_PRIVATE:directory};
  const args=['-F','/dev/null','-T','-o','ControlMaster=no','-o','ControlPath=none','-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no',
   '-o','ConnectTimeout=8','-o','ConnectionAttempts=1','-o','NumberOfPasswordPrompts=1','-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no',
   '-p',String(record.port),'-l',record.account,'--',record.host,command];
  return await new Promise<SshResult>(resolve=>{
   const child=execFile('/usr/bin/ssh',args,{env,timeout:20000,maxBuffer:65536,encoding:'utf8'},(error,out,err)=>{
    const exitCode=error?(typeof error.code==='number'?error.code:null):0;
    const truncated=error?.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'||Buffer.byteLength(out)+Buffer.byteLength(err)>65536;
    const uncertain=truncated||exitCode===null||exitCode===255;
    const redact=(s:string)=>s.replaceAll(record.password,'[密码已隐藏]');
    resolve({ok:!uncertain&&exitCode===0,exitCode,truncated,uncertain,stdout:uncertain?'':redact(out),
     stderr:uncertain?'SSH 操作未确认，请核对已知主机和执行结果。':redact(err)});
   });
   child.stdin?.end();
  });
 }catch{throw Error('未能启动本机 SSH 安全连接。');}
 finally{
  input.fill(0);
  try{if(fd!==undefined)closeSync(fd);}
  finally{rmSync(directory,{recursive:true,force:true});}
 }
}
