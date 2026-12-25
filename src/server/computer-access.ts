import {accountLinkInput} from './account-link.js';
import {privatePath} from '../shared/private-files.mjs';
import {execFile,spawn} from 'node:child_process';
import {constants,existsSync,lstatSync,openSync,closeSync,fstatSync,readFileSync,writeFileSync,renameSync,mkdirSync,linkSync,unlinkSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {hostname} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import express from 'express';
import {z} from 'zod';
import {sshHttpProxy} from './ssh-http-proxy.js';
import {openVpnNode,vpnNodeSettings} from './ssh-vpn-node.js';
import {openSshWss} from './ssh-wss.js';
import {deviceNameInput,computerOriginSchema,computerTokenSchema,decodeComputerConnection,encodeComputerConnection,type ComputerSetup} from '../shared/computer-connection.js';

const uuid=z.string().uuid(),secret=computerTokenSchema;
const basePath=z.string().regex(/^\/computers\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
const origin=computerOriginSchema;
const sshKey=z.string().regex(/^ssh-ed25519 [A-Za-z0-9+/]{68}={0,2}$/);
const sshSchema=z.object({host:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/),port:z.number().int().min(1).max(65535),user:z.literal('butler-computers'),remotePort:z.number().int().min(14330).max(14429),hostPublicKey:sshKey});
const enrolled=z.object({id:uuid,name:z.string().min(1).max(80),origin,basePath,secret,ssh:sshSchema}).strict();
const connector=z.object({origin,secret,basePath:basePath.optional()}).strict();
const adminConnector=z.object({origin,secret}).strict();
const invitationSchema=z.object({id:uuid,name:z.string().min(1).max(80),origin,token:secret,expiresAt:z.number().nullable()}).strict();
const keyPathSchema=z.string().refine(isAbsolute);
const grantSchema=enrolled.extend({keyPath:keyPathSchema}).strict();
const tunnelSchema=sshSchema.extend({keyPath:keyPathSchema}).strict();
const listenerSchema=z.object({origin,basePath,port:z.literal(4318)}).strict();
const pendingSchema=z.object({version:z.literal(1),origin,tokenHash:z.string().regex(/^[a-f0-9]{64}$/),keyPath:keyPathSchema,publicKey:sshKey,state:z.enum(['prepared','submitted'])}).strict();
const accountPendingSchema=z.object({origin,publicKey:sshKey,keyPath:keyPathSchema}).strict();
const pendingMessage='接入结果尚未确认，连接密钥已保留。请在管理电脑移除旧登记并生成新的接入码；不要重复提交原接入码。';
const failed=(message:string,status=409)=>Object.assign(Error(message),{status});
function present(path:string):boolean {try{lstatSync(path);return true;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}}
function privateDirectory(dir:string):void {
 const stat=lstatSync(dir);
 if(!stat.isDirectory()||stat.isSymbolicLink()||!privatePath(dir,stat))throw Error('本机数据目录权限不正确。');
}
function privateEnrollmentKey(dir:string,path:string):void {
 if(!isAbsolute(path)||dirname(resolve(path))!==resolve(dir)||!/^computer-key-[a-f0-9-]{36}$/i.test(basename(path)))throw Error('电脑连接密钥路径不正确。');
 const stat=lstatSync(path);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||!privatePath(path,stat))throw Error('电脑连接密钥权限不正确。');
}
function validateGrant(value:unknown,dir:string) {
 const grant=grantSchema.parse(value);
 if(grant.basePath!==`/computers/${grant.id}`||grant.ssh.host!==new URL(grant.origin).hostname)throw Error('已保存授权的电脑地址不一致。');
 privateEnrollmentKey(dir,grant.keyPath);
 return grant;
}
function readPrivate(path:string):unknown {
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size>16384||!privatePath(path,stat))throw Error('连接配置权限不正确。');return JSON.parse(readFileSync(fd,'utf8'));}finally{closeSync(fd);}
}
/** Rename replaces a symlink itself, never the file it points to. New grants/config
 * use link(2)'s no-replace guarantee so a conflicting identity cannot be clobbered. */
function writePrivateText(path:string,text:string,replace=true){
 const tmp=path+'.'+randomUUID()+'.tmp';
 try{writeFileSync(tmp,text,{mode:0o600,flag:'wx',flush:true});if(replace)renameSync(tmp,path);else linkSync(tmp,path);}
 finally{try{unlinkSync(tmp);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
}
function writePrivate(path:string,value:unknown,replace=true){writePrivateText(path,JSON.stringify(value,null,2),replace);}

/** Restore only missing files from a previously accepted private grant. Check all
 * existing identities before any write; never silently adopt or replace another. */
export function recoverComputerEnrollment(dataDir:string):boolean {
 const file=join(dataDir,'computer-enrollment.json');if(!present(file))return false;
 privateDirectory(dataDir);const grant=validateGrant(readPrivate(file),dataDir);
 const files:[string,z.ZodType,unknown][]=[
  ['computer-tunnel.json',tunnelSchema,{...grant.ssh,keyPath:grant.keyPath}],
  ['cloud-inbox.json',connector,{origin:grant.origin,basePath:grant.basePath,secret:grant.secret}],
  ['public-entry.json',listenerSchema,{origin:grant.origin,basePath:grant.basePath,port:4318}],
 ];
 const missing:[string,unknown][]=[];
 for(const [name,schema,expected] of files){
  const path=join(dataDir,name);
  if(!present(path)){missing.push([path,expected]);continue;}
  const actual=schema.safeParse(readPrivate(path));
  if(!actual.success||JSON.stringify(actual.data)!==JSON.stringify(schema.parse(expected)))throw failed('已保存的电脑授权与现有连接配置不一致，未覆盖任何配置。');
 }
 for(const [path,value] of missing)writePrivate(path,value,false);
 return missing.length>0;
}
const sshCommand=(command:'ssh'|'ssh-keygen')=>process.platform==='win32'
 ?join(process.env.SystemRoot||'C:\\Windows','System32','OpenSSH',command+'.exe')
 :'/usr/bin/'+command;
const keygen=async(path:string)=>{await promisify(execFile)(sshCommand('ssh-keygen'),['-t','ed25519','-N','','-C','mac-butler-computer','-f',path],{timeout:10000});return readFileSync(path+'.pub','utf8').trim().split(/\s+/).slice(0,2).join(' ');};
export class ComputerAccess {
 private busy=false;
 constructor(private options:{dataDir:string;channel?:'stable'|'development';publicReady?:boolean;previewOrigin?:string;fetch?:typeof fetch;keygen?:(path:string)=>Promise<string>}){}
 private async request(url:string,init:RequestInit,accountLink=false):Promise<any>{
  const response=await (this.options.fetch??fetch)(url,{...init,redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!response.ok&&accountLink){
   const messages:Record<number,string>={401:'接入授权已失效，请重新登录后重试。',403:'云端拒绝了本机接入，请确认帐号已激活且电脑接入未被撤销。',409:'本机帐号接入状态已改变，请重新登录后重试。',429:'接入请求较多，请稍后重试。'};
   throw failed(messages[response.status]??'云端帐号接入暂不可用，请稍后重试。',messages[response.status]?response.status:502);
  }
  if(!response.ok)throw Object.assign(Error(response.status===403?'这台电脑没有电脑列表管理权限。':'云端接入未完成，请检查地址或重新生成接入码。'),{status:response.status===403?403:502});
  return response.json();
 }
 private managementCredential(){
  if(this.options.channel!=='development')throw failed('电脑管理仅在开发版中提供。',403);
  const file=join(this.options.dataDir,'cloud-inbox.json');
  const config=present(file)?connector.parse(readPrivate(file)):null;
  const adminFile=join(this.options.dataDir,'computer-admin.json');
  if(present(adminFile)){
   privateDirectory(this.options.dataDir);
   const admin=adminConnector.parse(readPrivate(adminFile));
   if(config&&admin.origin!==config.origin)throw failed('电脑管理授权与本机云端地址不一致。',403);
   return admin;
  }
  if(config&&!config.basePath)return {origin:config.origin,secret:config.secret};
  throw failed('此开发版尚未获得云端电脑管理授权，请由维护者配置；安装开发版不会自动获得管理权限。',403);
 }
 connectorIdentity(){
  const file=join(this.options.dataDir,'cloud-inbox.json');if(!present(file))return null;
  privateDirectory(this.options.dataDir);return connector.parse(readPrivate(file));
 }
 displayName():string|null {
  const file=join(this.options.dataDir,'device-name.json');
  return present(file)?deviceNameInput.parse(readPrivate(file)).name:null;
 }
 setDisplayName(input:unknown){
  const value=deviceNameInput.parse(input);
  writePrivate(join(this.options.dataDir,'device-name.json'),value);
  return value;
 }
 status():ComputerSetup{
  const dir=this.options.dataDir;recoverComputerEnrollment(dir);const file=join(dir,'cloud-inbox.json');
  const channel=this.options.channel??'unknown';
  let canManage=false,managementMessage:string|undefined;
  if(channel==='development')try{canManage=!!this.managementCredential();}catch{
   managementMessage='此开发版尚未获得有效的云端电脑管理授权，请由维护者配置或检查；安装开发版不会自动获得管理权限。';
  }
  const capabilities:Pick<ComputerSetup,'channel'|'canManage'|'managementMessage'|'displayName'>={channel,canManage,managementMessage,displayName:this.displayName()};
  if(!present(file)){
   const pendingFile=join(dir,'computer-enrollment-pending.json');
   const pending=present(pendingFile)?pendingSchema.parse(readPrivate(pendingFile)):null;
   return {...capabilities,configured:false,name:hostname(),platform:process.platform,enrollmentPending:!!pending,enrollmentMessage:pending?(pending.state==='submitted'?pendingMessage:'本机连接密钥已保存，请输入原连接密码继续。'):undefined};
  }
  const config=connector.parse(readPrivate(file)),url=config.origin+(config.basePath??'')+'/';
  const preview=channel==='development'?this.configuredPreviewOrigin(config.origin):null;
  return{...capabilities,configured:true,owner:!config.basePath,name:hostname(),platform:process.platform,url,mobileUrl:preview?preview+'/':url,origin:config.origin,hostId:config.basePath?.slice('/computers/'.length),restartRequired:!!config.basePath&&!this.options.publicReady};
 }
 async admin(method:'GET'|'POST',action:'computers'|'invite'|'revoke'|'accounts'|'accounts/invitation'|'accounts/remove-pending',body?:unknown){
  const config=this.managementCredential();
  const response=await this.request(config.origin+'/api/hub/admin/'+action,{method,headers:{Authorization:`Bearer ${config.secret}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  if(action!=='invite')return response;
  const invitation=invitationSchema.parse(response);
  if(invitation.origin!==config.origin)throw failed('云端返回的邀请地址不匹配。',502);
  return {...invitation,connectionCode:encodeComputerConnection(invitation)};
 }
 private configuredPreviewOrigin(cloudOrigin:string):string|null {
  const addressFile=join(this.options.dataDir,'preview-address.json');
  if(existsSync(addressFile)){
   const address=z.object({origin}).strict().parse(readPrivate(addressFile)).origin;
   if(address===cloudOrigin)throw Error('手机预览必须使用独立网址。');
   return address;
  }
  if(this.options.previewOrigin){
   const previewOrigin=origin.parse(this.options.previewOrigin);
   if(previewOrigin===cloudOrigin)throw Error('开发预览必须使用独立网址。');
   return previewOrigin;
  }
  return null;
 }
 async previewConnection():Promise<{url:string|null;note:string}>{
  if(this.options.channel!=='development')return {url:null,note:'当前主机不提供开发入口。'};
  const file=join(this.options.dataDir,'cloud-inbox.json');
  if(!existsSync(file))return{url:null,note:'此电脑尚未配置公网连接。'};
  const config=connector.parse(readPrivate(file)),previewOrigin=this.configuredPreviewOrigin(config.origin);
  if(previewOrigin)return {url:previewOrigin+'/',note:'专属开发预览；使用此开发实例的独立连接授权。'};
  const response=await (this.options.fetch??fetch)(config.origin+(config.basePath??'')+'/api/hub/preview',{headers:{Authorization:`Bearer ${config.secret}`},redirect:'error',signal:AbortSignal.timeout(3000)});
  if(!response.ok)return{url:null,note:'公网预览网关尚未接通；本机预览可正常使用。'};
  const value=z.object({url:z.string().url().nullable(),note:z.string().max(300)}).strict().parse(await response.json());
  if(value.url){const url=new URL(value.url);if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash||url.origin===config.origin)throw Error('预览网址无效。');}
  return value;
 }
 async linkAccount(value:unknown):Promise<{hostId:string;restartRequired:boolean}> {
  const input=accountLinkInput.parse(value),dir=this.options.dataDir;
  if(this.busy)throw failed('正在接入，请稍候。');this.busy=true;
  try{
   mkdirSync(dir,{recursive:true,mode:0o700});privateDirectory(dir);recoverComputerEnrollment(dir);
   const config=this.connectorIdentity();
   if(config){
    if(config.origin!==input.origin)throw failed('本机已接入另一个云端，未修改现有连接。');
    if(!config.basePath)throw failed('此电脑仍使用旧主入口，请先由维护者确认其现有电脑登记。');
    const hostId=config.basePath.slice('/computers/'.length);
    const response=z.object({hostId:uuid}).strict().parse(await this.request(input.origin+'/api/account/hosts/claim',{method:'POST',headers:{Origin:input.origin,Authorization:'Bearer '+config.secret,'Content-Type':'application/json'},body:JSON.stringify({ticket:input.ticket,hostId})},true));
    if(response.hostId!==hostId)throw failed('云端返回的电脑身份不一致。',502);
    return {...response,restartRequired:!this.options.publicReady};
   }
   if(['public-entry.json','computer-tunnel.json','computer-enrollment-pending.json'].some(name=>present(join(dir,name))))throw failed('已有电脑接入配置，请先完成原接入；未覆盖现有配置。');
   const pendingFile=join(dir,'account-enrollment-pending.json');let pending:z.infer<typeof accountPendingSchema>;
   if(present(pendingFile)){
    pending=accountPendingSchema.parse(readPrivate(pendingFile));if(pending.origin!==input.origin)throw failed('待恢复的电脑接入属于另一个云端。');privateEnrollmentKey(dir,pending.keyPath);
   }else{
    const keyPath=join(dir,'computer-key-'+randomUUID()),publicKey=sshKey.parse(await (this.options.keygen??keygen)(keyPath));privateEnrollmentKey(dir,keyPath);
    pending={origin:input.origin,keyPath,publicKey};writePrivate(pendingFile,pending,false);
   }
   const result=enrolled.parse(await this.request(input.origin+'/api/account/hosts/enroll',{method:'POST',headers:{Origin:input.origin,'Content-Type':'application/json'},body:JSON.stringify({ticket:input.ticket,publicKey:pending.publicKey,name:hostname(),platform:process.platform})},true));
   if(result.origin!==input.origin||result.basePath!==`/computers/${result.id}`||result.ssh.host!==new URL(input.origin).hostname)throw failed('云端返回的电脑地址不匹配。',502);
   writePrivate(join(dir,'computer-enrollment.json'),{...result,keyPath:pending.keyPath},false);recoverComputerEnrollment(dir);unlinkSync(pendingFile);
   return {hostId:result.id,restartRequired:true};
  }finally{this.busy=false;}
 }
 /** Explicit local activation also opts this development instance into its own
  * saved connection. Merely restoring enrollment must remain local-only. */
 prepareActivation(){
  const dir=this.options.dataDir;
  if(!present(join(dir,'computer-enrollment.json')))throw failed('请先完成本机电脑接入。');
  recoverComputerEnrollment(dir);
  if(this.options.channel!=='development')return;
  // A provisioned independent preview already supplies its listener and origin.
  // Never replace that established route with a second public listener.
  if(present(join(dir,'remote-preview.json')))return;
  const config=this.connectorIdentity();if(!config?.basePath)throw failed('本机电脑接入身份不完整。');
  const file=join(dir,'development-public.json');
  if(present(file)){
   const existing=z.object({origin}).strict().parse(readPrivate(file));
   if(existing.origin!==config.origin)throw failed('开发版公网地址与本机接入不一致，未修改配置。');
   return;
  }
  writePrivate(file,{origin:config.origin},false);
 }
 async enroll(value:unknown){
  const code=z.object({connectionCode:z.string()}).strict().safeParse(value);
  let input:{origin:string;token:string};
  if(code.success)input=decodeComputerConnection(code.data.connectionCode);
  else if(this.options.channel==='stable')throw failed('请使用开发版提供的完整连接密码。',400);
  else input=z.object({origin,token:secret}).strict().parse(value);
  const dir=this.options.dataDir;
  if(this.busy)throw failed('正在接入，请稍候。');
  this.busy=true;
  try{
   mkdirSync(dir,{recursive:true,mode:0o700});privateDirectory(dir);
   recoverComputerEnrollment(dir);
   if(['public-entry.json','cloud-inbox.json','computer-tunnel.json'].some(name=>present(join(dir,name))))throw failed('这台电脑已配置公网连接。');
   const pendingFile=join(dir,'computer-enrollment-pending.json'),tokenHash=createHash('sha256').update(input.token).digest('hex');
   const previous=present(pendingFile)?pendingSchema.parse(readPrivate(pendingFile)):null;
   let pending:z.infer<typeof pendingSchema>;
   if(previous&&previous.origin===input.origin&&previous.tokenHash===tokenHash){
    if(previous.state==='submitted')throw failed(pendingMessage);
    privateEnrollmentKey(dir,previous.keyPath);pending=previous;
   }else{
    const keyPath=join(dir,'computer-key-'+randomUUID());const publicKey=sshKey.parse(await (this.options.keygen??keygen)(keyPath));
    privateEnrollmentKey(dir,keyPath);
    pending={version:1,origin:input.origin,tokenHash,keyPath,publicKey,state:'prepared'};
    writePrivate(pendingFile,pending);
   }
   // Persist the attempt before network I/O. After a crash/lost reply, the same
   // invitation must not silently generate a new identity or be submitted twice.
   writePrivate(pendingFile,{...pending,state:'submitted'});
   let result:z.infer<typeof enrolled>;
   try{
    result=enrolled.parse(await this.request(input.origin+'/api/hub/enroll',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:input.token,publicKey:pending.publicKey})}));
    if(result.origin!==input.origin||result.basePath!==`/computers/${result.id}`||result.ssh.host!==new URL(input.origin).hostname)throw Error('云端返回的电脑地址不匹配。');
   }catch{throw failed(pendingMessage,502);}
   let saved=false;
   try{
    writePrivate(join(dir,'computer-enrollment.json'),{...result,keyPath:pending.keyPath},false);saved=true;
    recoverComputerEnrollment(dir);unlinkSync(pendingFile);
   }catch{throw failed(saved?'云端授权已保存，本机配置尚未完成。请刷新页面恢复；现有连接配置不会被覆盖。':pendingMessage,503);}
   return{id:result.id,name:result.name,url:result.origin+result.basePath+'/',restartRequired:true};
  }finally{this.busy=false;}
 }

}

// The SSH process owns the reverse port; only one route can try it at a time.
export type TunnelTransport = 'direct' | 'http-proxy' | 'vpn-node' | 'wss';
export interface TunnelObservation {event:'start'|'exit'|'spawn-error'|'stop';transport?:TunnelTransport;code?:number;durationMs?:number}

// A local opt-in can only select this enrollment; it cannot supply a host or credentials.
export function wssEnrollment(dataDir:string) {
  privateDirectory(dataDir);
  const grant=validateGrant(readPrivate(join(dataDir,'computer-enrollment.json')),dataDir);
  const config=tunnelSchema.parse(readPrivate(join(dataDir,'computer-tunnel.json')));
  const entry=listenerSchema.parse(readPrivate(join(dataDir,'public-entry.json')));
  if(entry.origin!==grant.origin || entry.basePath!==grant.basePath ||
     JSON.stringify(config)!==JSON.stringify(tunnelSchema.parse({...grant.ssh,keyPath:grant.keyPath})))
    throw Error('WSS enrollment mismatch');
  return {origin:grant.origin,id:grant.id,keyPath:grant.keyPath};
}

export function startComputerTunnel(dataDir:string, publicPort=4318, observe?:(record:TunnelObservation)=>void):()=>void {
  if (!Number.isInteger(publicPort) || publicPort < 1024 || publicPort > 65535) throw Error('电脑连接监听端口无效。');
  const file = join(dataDir, 'computer-tunnel.json');
  if (!existsSync(file)) return () => {};
  const config = tunnelSchema.parse(readPrivate(file));
  const key = lstatSync(config.keyPath);
  if (!key.isFile() || key.isSymbolicLink() || !privatePath(config.keyPath,key)) throw Error('电脑连接密钥权限不正确。');
  const known = join(dataDir, 'computer-known-hosts');
  const host = config.port === 22 ? config.host : '[' + config.host + ']:' + config.port;
  writePrivateText(known, host + ' ' + config.hostPublicKey + '\n');

  const networkFile = join(dataDir, 'computer-tunnel-network.json');
  const network = present(networkFile) ? z.object({httpProxy:z.object({host:z.literal('127.0.0.1'),port:z.number().int().min(1).max(65535)}).strict()}).strict().parse(readPrivate(networkFile)) : undefined;
  const vpnFile = join(dataDir, 'computer-tunnel-vpn.json');
  const routes: TunnelTransport[] = ['direct'];
  const wssFile=join(dataDir,'computer-tunnel-wss.json');
  let wssId:string|undefined;
  if(present(wssFile)){
    try{
      const opt=z.object({deviceId:uuid,enabled:z.literal(true)}).strict().parse(readPrivate(wssFile));
      if(opt.deviceId===wssEnrollment(dataDir).id){
        wssId=opt.deviceId;
        routes.unshift('wss');
      }
    }catch{/* An invalid opt-in must not break existing routes. */}
  }
  if (network) routes.push('http-proxy');
  if (process.platform === 'win32' && present(vpnFile)) routes.push('vpn-node');
  const target = {host: config.host, port: config.port};
  const windows = process.platform === 'win32';
  let stopped = false, stopAttempt: (()=>void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  let wssDenied=false;

  function attempt(index: number) {
    if(wssDenied && routes[index]==='wss')index++;
    const transport = routes[index], started = Date.now();
    const lifetime = new AbortController();
    const record = (value: TunnelObservation) => { try { observe?.({...value, transport}); } catch { /* optional diagnostics */ } };
    const finish = (code?:number|null, failed=false) => {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      if (failed) record({event:'spawn-error'});
      record({event:stopped?'stop':'exit', ...(typeof code === 'number' && code >= 0 && code <= 255 ? {code} : {}),
        durationMs:Math.min(86400000, Math.max(0,Date.now()-started))});
      if (!stopped) {
        timer = setTimeout(() => attempt((index + 1) % routes.length), 5000);
        timer.unref();
      }
    };
    stopAttempt = () => finish();
    const failed = () => finish(undefined, true);
    const connect = (localPort?: number) => {
      if (lifetime.signal.aborted) return;
      try {
        const args = [
          '-F', windows ? 'NUL' : '/dev/null', '-N', '-T', '-p', String(localPort ?? config.port), '-i', config.keyPath,
          '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes',
          ...(localPort ? ['-o', 'HostKeyAlias=' + host] : []),
          '-o', 'UserKnownHostsFile="' + known.replace(/\\/g,'\\\\').replace(/"/g,'\\"') + '"',
          '-o', windows ? 'GlobalKnownHostsFile=NUL' : 'GlobalKnownHostsFile=/dev/null',
          '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=12',
          '-R', '127.0.0.1:' + config.remotePort + ':127.0.0.1:' + publicPort,
          config.user + '@' + (localPort ? '127.0.0.1' : config.host),
        ];
        const child = spawn(sshCommand('ssh'), args, {stdio:'ignore', windowsHide:true});
        const kill = () => child.kill();
        lifetime.signal.addEventListener('abort', kill, {once:true});
        child.once('error', failed);
        child.once('close', code => { lifetime.signal.removeEventListener('abort', kill); finish(code); });
      } catch { failed(); }
    };

    record({event:'start'});
    try {
      if (transport === 'direct') connect();
      else if (transport === 'wss') {
        const enrollment=wssEnrollment(dataDir);
        if(enrollment.id!==wssId)throw Error('WSS enrollment changed');
        openSshWss(enrollment,lifetime.signal,connect,(reason,status)=>{
          // Do not repeatedly submit a denied identity or a rejected proof.
          if(status===403 || status===401 || status===1008 || reason==='challenge' || reason==='proof')wssDenied=true;
          finish(undefined,true);
        });
      } else if (transport === 'vpn-node') {
        openVpnNode(vpnNodeSettings.parse(readPrivate(vpnFile)), target, dataDir, lifetime.signal, connect, failed);
      } else {
        const bridge = sshHttpProxy(target, network!.httpProxy);
        lifetime.signal.addEventListener('abort', () => bridge.close(), {once:true});
        bridge.server.once('error', failed);
        bridge.server.listen({port:0,host:'127.0.0.1',signal:lifetime.signal}, () => {
          const address = bridge.server.address();
          if (address && typeof address === 'object') connect(address.port);
          else failed();
        });
      }
    } catch { failed(); }
  }
  attempt(0);
  return () => { stopped = true; clearTimeout(timer); stopAttempt?.(); };
}

export function computerRoutes(access:ComputerAccess,onRestart?:()=>void,onAccountLinked?:()=>void){
 const router=express.Router();
 router.use((_req,res,next)=>res.locals.accessMode==='local'?next():res.status(403).json({error:'请在本机配置电脑接入。'}));
 router.get('/',(_req,res)=>res.json({defaultId:'main',computers:[{id:'main',name:hostname(),platform:process.platform,url:'/',online:true}]}));
 router.get('/setup',(_req,res)=>res.json(access.status()));
 router.get('/admin',async(_req,res)=>res.json(await access.admin('GET','computers')));
 router.get('/admin/accounts',async(_req,res)=>res.json(await access.admin('GET','accounts')));
 router.use(express.json({limit:'2kb',inflate:false}));
 router.post('/admin/accounts/remove-pending',async(req,res)=>{const body=z.object({accountId:uuid}).strict().parse(req.body);res.json(await access.admin('POST','accounts/remove-pending',body));});
 router.post('/admin/accounts/invitation',async(req,res)=>{const body=z.object({accountId:uuid}).strict().parse(req.body);res.json(await access.admin('POST','accounts/invitation',body));});
 router.post('/admin/invite',async(req,res)=>{const body=z.object({name:z.string().trim().min(1).max(80),platform:z.enum(['darwin','linux'])}).strict().parse(req.body);res.json(await access.admin('POST','invite',body));});
 router.post('/admin/revoke',async(req,res)=>{const body=z.object({id:uuid}).strict().parse(req.body);res.json(await access.admin('POST','revoke',body));});
 router.post('/restart',(req,res)=>{z.object({whenIdle:z.literal(true).optional()}).strict().parse(req.body);if(!onRestart)return res.status(409).json({error:'当前运行方式不支持自动重启。'});access.prepareActivation();onRestart();res.json({restarting:true});});
 router.post('/account/link',async(req,res)=>{
  const linked=await access.linkAccount(req.body);onAccountLinked?.();res.json(linked);
 });
 router.post('/enroll',async(req,res)=>res.json(await access.enroll(req.body)));
 return router;
}
