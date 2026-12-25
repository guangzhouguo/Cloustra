import {isIP} from 'node:net';
import {documentTabCaller} from './document-tabs.mjs';

const googleEndpoint='https://accounts.google.com/o/oauth2/v2/auth';
const webCallback=/^\/(?:computers\/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\/)?api\/mail\/oauth\/callback$/;
const localPage=/^\/(?:_developer-preview\/(?:r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/)?)?(?:index\.html)?$/;
const digest=/^[A-Za-z0-9_-]{43}$/;

function validCallback(value,local,target){
 const url=new URL(value);
 if(value!==url.origin+url.pathname)return false;
 if(url.protocol==='http:')return local&&url.hostname==='127.0.0.1'&&Number(url.port)>=1024&&url.pathname==='/oauth/callback';
 if(url.protocol!=='https:'||!webCallback.test(url.pathname)||isIP(url.hostname)||url.hostname.endsWith('.localhost'))return false;
 const labels=url.hostname.split('.');
 if(labels.length<2||!labels.every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))return false;
 // A local host can use its registered web client. Remote callbacks must
 // return to this console or the canonical computer behind its preview.
 return local||[target.url,target.id].some(base=>base&&new URL('api/mail/oauth/callback',base).href===value);
}

// Match the host's complete Google mail authorization request. Requiring its
// canonical encoding rules out userinfo, fragments and nonstandard URL forms.
function validAuthorization(value,local,target){
 if(typeof value!=='string'||value.length>8192)return false;
 const params=new URL(value).searchParams;
 if(value!==googleEndpoint+'?'+params.toString()||params.size!==9)return false;
 return params.get('response_type')==='code'&&params.get('scope')==='openid email https://mail.google.com/'&&
  params.get('access_type')==='offline'&&params.get('prompt')==='consent'&&params.get('code_challenge_method')==='S256'&&
  digest.test(params.get('state'))&&digest.test(params.get('code_challenge'))&&/^[\w.-]{1,512}$/.test(params.get('client_id')??'')&&
  validCallback(params.get('redirect_uri'),local,target);
}

export async function openGoogleMailOAuth(event,value,{tabs,home,accounts,openExternal}){
 try{
  const tab=documentTabCaller(event,tabs,home);
  if(tab!==tabs.current()||tabs.hidden||tab.taskId||tab.hostBrowser||tab.popup||tab.loadFailed)return false;
  const page=new URL(event.senderFrame.url),target=tab.context?.target;
  if(page.username||page.password||page.searchParams.has('butlerToolWindow'))return false;
  const local=tab.home&&tab.context?.mode==='local';
  if(local){
   if(page.protocol!=='http:'||page.hostname!=='127.0.0.1'||!localPage.test(page.pathname))return false;
  }else if(page.protocol!=='https:'||page.origin+page.pathname!==target?.url)return false;
  if(target?.accountId)accounts.credential(target.accountId);
  if(!validAuthorization(value,local,target))return false;
  await openExternal(value);
  return true;
 }catch{
  // Browser launch errors can contain the full URL, including the flow state.
  return false;
 }
}
