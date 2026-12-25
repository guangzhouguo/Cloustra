import {createHash} from 'node:crypto';

const failure=(code,message)=>Object.assign(Error(message),{code});
const computerPath=/^\/computers\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\/?$/i;
export function parseBrowserTarget(value,{name,allowHTTP=false}={}){
 try{
  if(typeof value!=='string'||value.length>2048||/[\\\s%]/.test(value)||/(?:^|\/)\.\.?(?:\/|$)/.test(value))throw Error();
  const url=new URL(value);
  if(!(url.protocol==='https:'||allowHTTP&&url.protocol==='http:')||url.username||url.password||url.search||url.hash||!(url.pathname==='/'||computerPath.test(url.pathname)))throw Error();
  if(!url.pathname.endsWith('/'))url.pathname+='/';
  return {id:url.href,url:url.href,name:typeof name==='string'&&name.trim()?name.trim().slice(0,120):url.host};
 }catch{throw failure('INVALID_ENTRY','连接入口无效，请使用这台电脑的完整 HTTPS 访问地址。');}
}

export function targetFromSetup(setup,options={}){
 if(!setup||typeof setup!=='object'||typeof setup.configured!=='boolean')throw failure('SETUP_UNAVAILABLE','暂时无法读取本机接入状态，请检查后台后重试。');
 if(setup.enrollmentPending)throw failure('ENROLLMENT_PENDING','这台电脑的接入尚未完成，请在本机接入设置继续处理。');
 if(!setup.configured)throw failure('NOT_ENROLLED','这台电脑尚未开通网页版访问，请先在本机接入设置完成登记。');
 if(setup.restartRequired)throw failure('RESTART_REQUIRED','接入信息已保存，请在本机接入设置重启后台后重试。');
 const identity=parseBrowserTarget(setup.url,{...options,name:setup.name});
 return {...parseBrowserTarget(setup.mobileUrl??setup.url,{...options,name:setup.name}),id:identity.id};
}

export const targetPartition=target=>createHash('sha256').update(JSON.stringify(target.accountId?[target.id,target.url,target.accountId]:[target.id,target.url])).digest('hex').slice(0,32);

// A hub origin is not a computer identity. Only public static assets may leave
// the bound computer's path; authenticated API/event requests may not.
export function allowsControlURL(targetURL,value,{resource=false}={}){
 try{
  const base=new URL(targetURL),url=new URL(value);
  if(url.protocol==='wss:')url.protocol='https:';else if(url.protocol==='ws:')url.protocol='http:';
  if(url.origin!==base.origin||url.username||url.password||/%(?:25|2e|2f|5c)/i.test(url.pathname))return false;
  if(base.pathname==='/')return !/^\/computers(?:\/|$)/i.test(url.pathname);
  const prefix=base.pathname.endsWith('/')?base.pathname:base.pathname+'/';
  if(url.pathname===prefix.slice(0,-1)||url.pathname.startsWith(prefix))return true;
  return resource&&(/^\/(?:assets|icons)\//.test(url.pathname)||['/favicon.ico','/manifest.webmanifest','/icon.svg'].includes(url.pathname));
 }catch{return false;}
}
