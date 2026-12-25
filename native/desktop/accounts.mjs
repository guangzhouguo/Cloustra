import {readFile,writeFile,rename,mkdir,lstat,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {accountFetch} from './account-transport.mjs';
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i,credential=/^[A-Za-z0-9_-]{43}$/;
function canonical(value){const url=URL.parse(value);if(url?.protocol!=='https:'||url.origin!==value||url.username||url.password)throw Error('帐号服务地址无效');return url.origin;}
const gatewayMismatch='已保存的帐号属于另一个云端。原配置已保留，请重新登录本机使用的云端。';
// Normalize the account directory before it reaches the renderer, saved tabs or disk.
function state(value,origin,developmentAllowed){
 if(!uuid.test(value?.account?.id)||typeof value.account.username!=='string'||!uuid.test(value?.session?.id)||!Number.isFinite(value.session.expiresAt)||!Array.isArray(value.hosts)||value.hosts.length>256||typeof value.csrfToken!=='string')throw Error('帐号服务返回的数据无效');
 if(value.account.activation!==undefined&&!['pending','active'].includes(value.account.activation))throw Error('帐号激活状态无效');
 if(value.account.email!=null&&typeof value.account.email!=='string')throw Error('帐号邮箱资料无效');
 const hosts=value.hosts.map(row=>{if(!uuid.test(row?.id)||row.url!==origin+'/computers/'+row.id+'/'||typeof row.name!=='string')throw Error('帐号设备目录不匹配');let developmentUrl;if(developmentAllowed&&row.developmentUrl){const entry=new URL(row.developmentUrl);if(entry.protocol!=='https:'||entry.hostname!==new URL(origin).hostname||entry.origin===origin||entry.pathname!=='/'||entry.username||entry.password||entry.search||entry.hash)throw Error('帐号开发入口不匹配');developmentUrl=entry.href;}return {id:row.id,url:row.url,...(developmentUrl?{developmentUrl}:{}),name:row.name.slice(0,80),platform:row.platform,online:row.online===true};});
 const start=value.inboxStart;
 const setup=start==='enroll'||typeof start==='string'&&credential.test(start)?{inboxStart:start}:{};
 return {...setup,account:{id:value.account.id,username:value.account.username,brainId:value.account.brainId??null,email:value.account.email??null,emailVerified:value.account.emailVerified===true,...(['ready','sending','sent','failed','expired','locked'].includes(value.account.emailActivation)?{emailActivation:value.account.emailActivation}:{}),activation:value.account.activation??'active'},session:{id:value.session.id,deviceName:value.session.deviceName,expiresAt:value.session.expiresAt},csrfToken:value.csrfToken,hosts};
}
/** Main-process only. The renderer gets profile metadata; never the account bearer. */
export class AccountClient {
 constructor({profile,safeStorage,fetch=accountFetch,origin,developmentAllowed=true,onChange=()=>{},onInvalid=()=>{}}){Object.assign(this,{profile,safeStorage,fetch,developmentAllowed,onChange,onInvalid});this.file=join(profile,'account.json');this.defaultOrigin=origin?canonical(origin):null;this.origin=this.defaultOrigin;this.data=null;this.token=null;this.selectedId=null;this.connectionDeviceId=null;this.developmentMode=false;this.generation=0;this.writes=Promise.resolve();this.status='signed-out';}
 setOrigin(value){if(!this.developmentAllowed||this.token&&value!==this.origin)throw Error('请先退出当前帐号');this.origin=canonical(value);}
 // A registered desktop owns its gateway. A packaged default is only for
 // first enrollment. Never treat an old account cache as a routing decision.
 async useStableHost(setup){
  if(this.developmentAllowed||setup?.channel!=='stable')throw Error('桌面入口与后台构建通道不一致。');
  if(typeof setup.configured!=='boolean'||!setup.configured&&setup.origin!=null)throw Error('未能确认本机云端配置，请稍后重试。');
  const origin=setup.configured?canonical(setup.origin):this.defaultOrigin;
  if(setup.configured&&setup.url!=null&&URL.parse(setup.url)?.origin!==origin)throw Error('未能确认本机云端配置，请稍后重试。');
  if(this.restoring)await this.restoring;
  if(this.origin!==origin){
   this.origin=origin;
   if(this.token){
    this.gatewayWarning=gatewayMismatch;
    await this.clearSession({keepSaved:true});
    throw Error(gatewayMismatch);
   }
   ++this.generation;
  }
  if(!this.restoring)await (this.restoring=this.load());
 }
 snapshot(){return {origin:this.origin,profile:this.data?.account??null,hosts:this.data?.hosts??[],selectedId:this.selectedId,status:this.status,...(this.gatewayWarning?{gatewayWarning:this.gatewayWarning}:{})};}
 safe(){if(!this.safeStorage.isEncryptionAvailable()||this.safeStorage.getSelectedStorageBackend?.()==='basic_text')throw Error('系统安全存储尚未就绪，请先开启系统钥匙串或密钥环。');}
 credential(accountId){if(!this.token||!this.data||this.data.account.id!==accountId||this.data.session.expiresAt<=Date.now())throw Error('请重新登录云舱帐号');return {id:accountId,sessionId:this.data.session.id,token:this.token};}
 async persist(){
  const saved=this.token?{origin:this.origin,token:this.token,data:this.data,selectedId:this.selectedId,connectionDeviceId:this.connectionDeviceId,developmentMode:this.developmentMode,developmentDevices:this.developmentDevices}:null;
  const encrypted=saved?(this.safe(),this.safeStorage.encryptString(JSON.stringify(saved)).toString('base64')):null;
  this.writes=this.writes.catch(()=>{}).then(async()=>{if(!encrypted){await unlink(this.file).catch(error=>{if(error.code!=='ENOENT')throw error;});return;}
   await mkdir(this.profile,{recursive:true,mode:0o700});const temporary=this.file+'.tmp';await writeFile(temporary,JSON.stringify({version:1,encrypted}),{mode:0o600});await rename(temporary,this.file);
  });return this.writes;
 }
 async load(){try{
  const info=await lstat(this.file);if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||(process.platform!=='win32'&&(info.mode&0o077))||info.size>262144)throw Error('帐号存储权限不正确');
  const saved=JSON.parse(await readFile(this.file,'utf8'));if(saved.version!==1)throw Error('帐号存储版本不支持');
  this.safe();
  const decoded=JSON.parse(this.safeStorage.decryptString(Buffer.from(saved.encrypted,'base64'))),origin=canonical(decoded.origin);
  if(!this.developmentAllowed&&origin!==this.origin){this.gatewayWarning=gatewayMismatch;throw Error(gatewayMismatch);}
  const data=state(decoded.data,origin,this.developmentAllowed);
  if(!credential.test(decoded.token)||data.session.expiresAt<=Date.now())throw Error('帐号登录已失效');
  if(this.developmentAllowed)this.origin=origin;
  this.token=decoded.token;this.data=data;this.selectedId=typeof decoded.selectedId==='string'?decoded.selectedId:null;this.developmentMode=this.developmentAllowed&&decoded.developmentMode===true;this.status='offline';
  if(this.developmentAllowed&&Array.isArray(decoded.developmentDevices))this.developmentDevices=[...new Set(decoded.developmentDevices.filter(id=>typeof id==='string'&&id.length<=2048))].slice(0,256);
  this.connectionDeviceId=typeof decoded.connectionDeviceId==='string'&&decoded.connectionDeviceId.length<=2048?decoded.connectionDeviceId:null;
 }catch(error){if(error.code!=='ENOENT')this.warning=error.message;}this.onChange();}
 async request(path,{body,token=this.token,csrf=this.data?.csrfToken,signal}={}){
  if(!this.origin)throw Error('此安装尚未配置帐号服务，暂时无法登录或注册。');
  const deadline=AbortSignal.timeout(15000);
  const response=await this.fetch(this.origin+'/api/account/'+path,{method:body===undefined?'GET':'POST',redirect:'error',cache:'no-store',signal:signal?AbortSignal.any([signal,deadline]):deadline,headers:{Origin:this.origin,...(token?{Cookie:'__Host-cloustra-account='+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Cloustra-Account-CSRF':csrf??''})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const text=await response.text();if(text.length>262144)throw Error('帐号响应过大');let value;try{value=JSON.parse(text);}catch{throw Error('帐号服务尚未启用或正在更新');}
  if(!response.ok)throw Object.assign(Error(typeof value.error==='string'?value.error:'帐号请求未完成'),{status:response.status});return {value,response};
 }
 async login(action,body){
  if(!['login','register','recover'].includes(action))throw Error('帐号操作无效');this.safe();const version=++this.generation;
  const {value,response}=await this.request(action,{body,token:null,csrf:null});
  if(version!==this.generation)return {};
  const data=state(value,this.origin,this.developmentAllowed);
  const cookies=response.headers.getSetCookie?.()??[response.headers.get('set-cookie')??''];const match=cookies.map(cookie=>/^__Host-cloustra-account=([A-Za-z0-9_-]{43});?/.exec(cookie)).find(Boolean);if(!match)throw Error('帐号登录凭据缺失');
  const previous=this.data?.account.id;if(previous&&previous!==data.account.id)await this.onInvalid();if(version!==this.generation)return {};
  if(previous&&previous!==data.account.id){this.connectionDeviceId=null;this.developmentMode=false;this.developmentDevices=[];}
  this.gatewayWarning=undefined;this.data=data;this.token=match[1];this.status='online';this.selectedId=null;await this.persist();this.onChange();return {recoveryCode:credential.test(value.recoveryCode??'')?value.recoveryCode:undefined};
 }
 refresh(){
  if(!this.token)return Promise.resolve();
  if(this.refreshing?.version===this.generation)return this.refreshing.promise;
  const version=this.generation,promise=this.refreshOnce().finally(()=>{if(this.refreshing?.promise===promise)this.refreshing=null;});
  this.refreshing={version,promise};return promise;
 }
 async refreshOnce(){
  if(!this.token)return;const version=this.generation;
  try{const {value}=await this.request('session');if(version!==this.generation)return;const next=state(value,this.origin,this.developmentAllowed);if(next.account.id!==this.data.account.id||next.session.id!==this.data.session.id)throw Object.assign(Error('帐号身份已改变'),{status:401});this.data=next;this.status='online';await this.persist();}
  catch(error){if(version!==this.generation)return;if(error.status===401){await this.logout({remote:false});}else this.status='offline';throw error;}finally{this.onChange();}
 }
 async setDevelopmentMode(enabled,devices){if(!this.developmentAllowed)return;this.developmentMode=enabled;if(devices)this.developmentDevices=[...devices];await this.persist();}
 async select(id){this.selectedId=id;await this.persist();}
 async setConnectionDevice(id){if(typeof id!=='string'||!id||id.length>2048)throw Error('连接设备无效');this.connectionDeviceId=id;await this.persist();}
 async mutate(path,body){const version=this.generation,{value}=await this.request(path,{body});if(version!==this.generation)throw Error('帐号已切换');return value;}
 async clearSession({keepSaved=false}={}){
  ++this.generation;this.token=null;this.data=null;this.selectedId=null;this.connectionDeviceId=null;this.developmentMode=false;this.developmentDevices=[];this.status='signed-out';
  if(!keepSaved)await this.persist();
  await this.onInvalid();this.onChange();
 }
 async logout({remote=true}={}){
  const {token,origin}=this,csrf=this.data?.csrfToken;
  await this.clearSession();
  if(remote&&token&&this.origin===origin)await this.request('logout',{body:{},token,csrf});
 }
}
