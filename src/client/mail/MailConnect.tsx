import {uiText} from '../language';
import {useEffect,useRef,useState} from 'react';
import type {MailAccountSummary,MailCapabilities,MailOAuthFlow,MailOAuthStatus,MailProvider,MailServer} from '../../shared/mail';
import {normalizeGmailAppPassword} from '../../shared/mail';
import {apiPost,apiGet,ApiResponseError,errorText,isLocalContentAccess} from '../api';
import {Icon} from '../icons';
import {webmailNames,type MailDirectory} from './useMailAccounts';

const official={qq:'https://mail.qq.com/',gmail:'https://mail.google.com/'};

declare global {interface Window {cloustraMailOAuth?:{openGoogle:(url:string)=>Promise<boolean>}}}

type ConnectionProps={
 capabilities:MailCapabilities|null;
 initial?:{provider:'qq'|'gmail';address?:string;reconnectAccountId?:string};
 connectWeb?:MailDirectory['connectWeb'];
 onClose:()=>void;
 onConnected:(account?:MailAccountSummary,webId?:string)=>void;
};
export function MailConnect({capabilities,connectWeb,initial,onClose,onConnected}:ConnectionProps){
 const providers=capabilities?.providers??[];
 const reconnectAccountId=initial?.reconnectAccountId;
 const choices=connectWeb?[
  {id:'qq' as const,name:webmailNames.qq},{id:'gmail' as const,name:webmailNames.gmail},
  ...providers.filter(p=>p.id!=='qq'&&p.id!=='gmail'&&capabilities?.canConfigure),
 ]:providers;
 const [provider,setProvider]=useState<MailProvider>(()=>initial?.provider??(!connectWeb&&providers.some(p=>p.id==='gmail')?'gmail':choices[0]?.id??'gmail')),[address,setAddress]=useState(initial?.address??''),[label,setLabel]=useState(''),[username,setUsername]=useState(''),[password,setPassword]=useState(''),[agent,setAgent]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[flow,setFlow]=useState<MailOAuthFlow|null>(null),[authUrl,setAuthUrl]=useState('');
 const [imap,setImap]=useState<MailServer>({host:'',port:993,security:'tls'}),[smtp,setSmtp]=useState<MailServer>({host:'',port:465,security:'tls'});
 const attempt=useRef(crypto.randomUUID()),mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const preset=providers.find(p=>p.id===provider),oauth=provider==='gmail'?'google':provider==='outlook'?'microsoft':null;
 useEffect(()=>{if(!flow)return;const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{const result=await apiGet<MailOAuthStatus>('/api/mail/oauth/status?'+new URLSearchParams({flowId:flow.flowId}),controller.signal);if(controller.signal.aborted)return;if(result.status==='connected'){onConnected(result.account);return;}if(result.status==='failed'){setError(result.error||'邮箱授权未完成。');setFlow(null);return;}timer=setTimeout(poll,2000);}catch(e){if(!controller.signal.aborted){setError(errorText(e));setFlow(null);}}};void poll();return()=>{controller.abort();clearTimeout(timer);};},[flow]);
 const [configured,setConfigured]=useState(false);
 const googleReady=capabilities?.oauth.google||configured;
 const webProvider=provider==='qq'||provider==='gmail'?provider:null;
 // Prepare the renderer while the user chooses a sign-in method. No host
 // tab or provider connection is created until the explicit sign-in action.
 useEffect(()=>{
  if(webProvider&&connectWeb&&!initial)void import('./HostWebmail').catch(()=>{});
 },[webProvider,!!connectWeb,!!initial]);
 const webLogin=!initial&&!!connectWeb&&!!webProvider;
 const login=async()=>{
  if(busy||flow||!webProvider||!connectWeb||initial)return;
  setBusy(true);setPassword('');setError('');
  try{
   const id=await connectWeb(webProvider);
   if(mounted.current)onConnected(undefined,id);
  }catch{
   if(mounted.current)setError('未能打开邮箱官网。请关闭窗口并刷新邮箱列表，查看连接状态。');
  }finally{if(mounted.current)setBusy(false);}
 };
 const local=isLocalContentAccess();
 const nativeGoogle=oauth==='google'?window.cloustraMailOAuth:undefined;
 const needsDesktopUpdate=oauth==='google'&&!nativeGoogle&&(window.cloustraDocumentTabs?.version===1||/\bElectron\//.test(navigator.userAgent));
 const openGoogle=async(url:string)=>{
  setError('');
  const opened=await nativeGoogle?.openGoogle(url).catch(()=>false);
  if(!opened&&mounted.current)setError('未能打开系统浏览器。请在当前邮局窗口重新打开 Google 登录页。');
 };
 const authorize=async(setupDesktop=false)=>{
  if(!oauth||needsDesktopUpdate||flow||busy)return;
  const popup=nativeGoogle?null:window.open('about:blank','_blank');
  if(popup)popup.opener=null;
  setBusy(true);setError('');setPassword('');
  try{
   const result=await apiPost<MailOAuthFlow>('/api/mail/oauth/start',{provider:oauth,reconnectAccountId,...(setupDesktop?{setupDesktop:true}:{})},setupDesktop?120000:60000);
   const url=new URL(result.authorizationUrl);
   if(url.username||url.password||url.hash||(oauth==='google'
    ?url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth'
    :url.origin!=='https://login.microsoftonline.com'))throw Error('授权地址不可验证。');
   if(!mounted.current){popup?.close();return;}
   if(setupDesktop)setConfigured(true);
   setAuthUrl(url.href);setFlow(result);
   if(nativeGoogle)await openGoogle(url.href);
   else if(popup)popup.location.href=url.href;
  }catch(e){
   popup?.close();
   if(mounted.current)setError(errorText(e));
  }finally{if(mounted.current)setBusy(false);}
 };
 const connect=async()=>{
  if(busy||flow)return;
  const secret=provider==='gmail'?normalizeGmailAppPassword(password):provider==='qq'?password.replace(/\s/g,''):password;
  if(secret===null){setError('请输入 Google 生成的 16 位应用专用密码。');return;}
  if(provider==='qq'&&!/^[a-zA-Z]{16}$/.test(secret)){
   setError(uiText('请输入 QQ 邮箱生成的 16 位字母授权码。请勿填写登录密码或短信验证码。'));
   return;
  }
  setBusy(true);setError('');
  try{
   const result=await apiPost<MailAccountSummary>('/api/mail/accounts',{
    requestId:attempt.current,reconnectAccountId,input:{provider,address,label,agentEnabled:agent,...(username?{username}:{}),...(provider==='custom'?{imap,smtp}:{})},password:secret,
   },60000);
   if(mounted.current){setPassword('');onConnected(result);}
  }catch(e){
   if(mounted.current)setError(errorText(e)+(e instanceof ApiResponseError&&e.status<500?'':' 如连接结果不确定，请关闭此窗口后刷新账号列表。'));
  }finally{if(mounted.current)setBusy(false);}
 };
 const passwordForm=<form onSubmit={e=>{e.preventDefault();void connect();}}>
  {provider==='gmail'&&<p className="mail-muted">{uiText('请先开启 Google 两步验证，再用要连接的账号')}<a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">{uiText('生成应用专用密码')}</a>{uiText('。粘贴 16 位密码即可，空格会自动去除。请勿输入 Google 登录密码。')}</p>}
  {provider==='qq'&&<p className="mail-muted"><a href={official.qq} target="_blank" rel="noopener noreferrer">{uiText('前往 QQ 邮箱')}</a>{uiText('，在「设置 → 账号与安全」开启 IMAP/SMTP，生成 16 位客户端授权码。只需授权一次，主机会自动接收邮件和正文。')}</p>}
  <fieldset disabled={busy||!!flow}>
   <label>{uiText('邮箱地址')}<input type="email" required autoComplete="username" readOnly={!!initial?.address&&(provider==='qq'||!!reconnectAccountId)} value={address} onChange={e=>setAddress(e.target.value)}/></label>
   {!reconnectAccountId&&!(initial?.address&&provider==='qq')&&<label>{uiText('账号名称')}<input value={label} onChange={e=>setLabel(e.target.value)} maxLength={100} placeholder={uiText('例如 工作邮箱')}/></label>}
   {provider==='custom'&&<>
    <label>{uiText('登录用户名')}<input value={username} onChange={e=>setUsername(e.target.value)} placeholder={uiText('默认使用邮箱地址')}/></label>
    {([{name:'IMAP',value:imap,set:setImap},{name:'SMTP',value:smtp,set:setSmtp}]).map(server=><div key={server.name} className="mail-server">
     <label>{server.name}{uiText(' 服务器')}<input required value={server.value.host} onChange={e=>server.set({...server.value,host:e.target.value})}/></label>
     <div className="mail-field-pair"><label>{uiText('端口')}<input type="number" required min={1} max={65535} value={server.value.port} onChange={e=>server.set({...server.value,port:Number(e.target.value)})}/></label><label>{uiText('加密')}<select value={server.value.security} onChange={e=>server.set({...server.value,security:e.target.value as MailServer['security']})}><option value="tls">TLS</option><option value="starttls">STARTTLS</option></select></label></div>
    </div>)}
   </>}
   <label>{provider==='gmail'?uiText('应用专用密码'):provider==='qq'&&(initial||connectWeb)?uiText('客户端授权码'):uiText('客户端授权码 / 密码')}<input type="password" required autoComplete="new-password" placeholder={provider==='qq'?uiText('16 位客户端授权码'):undefined} value={password} onChange={e=>setPassword(e.target.value)}/></label>
   {!reconnectAccountId&&<label className="mail-check"><input type="checkbox" checked={agent} onChange={e=>setAgent(e.target.checked)}/>{uiText('允许 Agent 读取邮件、整理附件和建立草稿（发送仍需本人确认）')}</label>}
  </fieldset>
  <footer><button className="mail-primary" type="submit" disabled={busy||!!flow}>{busy?uiText('正在验证连接…'):uiText('连接账号')}</button></footer>
 </form>;
 const protocol=<>
   {oauth&&<div className="mail-oauth">
    {oauth==='google'&&!googleReady?<>
     {local?<p>{uiText('这台主机尚未配置云舱的 Google 登录。配置一次后，就能在 Google 官网用平时的账号和密码登录。')}</p>
      :<p>{uiText('此远程入口尚未开通 Google 登录。请在主机的邮局连接 Gmail，连接后可在这里使用。')}</p>}
     {local&&capabilities?.canSetupGoogle&&!needsDesktopUpdate&&<details>
      <summary>{uiText('首次配置 Google 登录（维护者）')}</summary>
      <p className="mail-muted">{uiText('请在 Google Cloud 为云舱创建桌面应用客户端，在本机选择下载的 JSON 文件。测试期间请把要登录的邮箱加入测试用户。无需填写邮箱密码。')}</p>
      <button type="button" disabled={busy} onClick={()=>void authorize(true)}>{busy?uiText('正在等待选择文件…'):uiText('选择客户端文件并登录')}</button>
     </details>}
    </>:<>
     {oauth==='google'&&!flow&&<p className="mail-muted">{uiText('在 Google 官网使用平时的账号和密码登录。授权后，邮局会自动连接。')}</p>}
     <button className="mail-primary" type="button" disabled={busy||!!flow||needsDesktopUpdate||oauth==='microsoft'&&!capabilities?.oauth.microsoft} onClick={()=>void authorize()}>{uiText('使用 ')}{oauth==='google'?'Google':'Microsoft'}{uiText(' 登录')}</button>
     {oauth==='microsoft'&&!capabilities?.oauth.microsoft&&<p>{uiText('当前连接尚未配置 Microsoft 登录，请由维护者登记云舱自己的 OAuth 客户端及对应回调地址。远程登录需要已登记的 HTTPS 回调。')}</p>}
    </>}
    {needsDesktopUpdate&&<p>{uiText('请更新云舱桌面端，或在系统浏览器中打开邮局后登录。')}</p>}
    {flow&&<p role="status">{uiText('请在授权页面完成登录，连接结果会自动显示。')}{nativeGoogle
     ?<button type="button" disabled={busy} onClick={()=>void openGoogle(authUrl)}>{uiText('重新打开 Google 登录页')}</button>
     :<a href={authUrl} target="_blank" rel="noopener noreferrer">{uiText('打开授权页面')}</a>}</p>}
   </div>}
   {provider==='gmail'?<details open={initial&&!googleReady?true:undefined}><summary>{uiText('使用应用专用密码连接（备用）')}</summary>{passwordForm}</details>:provider!=='outlook'&&passwordForm}
 </>;
 const canConnect=capabilities?.canConfigure&&!!preset;
 const credentialsNote=<small>{uiText('凭据仅保存在所选主机的独立凭据库中')}</small>;
 const external=!initial&&webProvider&&!connectWeb&&<p className="mail-web-external"><a href={official[webProvider]} target="_blank" rel="noopener noreferrer">{uiText('打开 ')}{webmailNames[webProvider]}{uiText(' 官网 ↗')}</a>{uiText('　通过此链接登录，邮件不会同步到邮局。需要同步时，请通过所选主机连接。')}</p>;
 return <div className="mail-overlay"><section className="mail-dialog" role="dialog" aria-modal="true" aria-label={uiText('连接邮箱')}>
  <header><div><h2>{reconnectAccountId?uiText('重新授权'):initial?.provider==='qq'?uiText('配置 QQ 邮箱 IMAP'):initial?uiText('开启自动收信'):uiText('连接邮箱')}</h2>{!webLogin&&credentialsNote}</div><button type="button" aria-label={uiText('关闭连接窗口')} onClick={onClose}><Icon name="close"/></button></header>
   {!initial&&<div className="mail-provider-grid">{choices.map(p=><button type="button" key={p.id} aria-pressed={provider===p.id} disabled={busy||!!flow} onClick={()=>{setProvider(p.id);setPassword('');setAgent(false);setError('');attempt.current=crypto.randomUUID();}}>{p.name}</button>)}</div>}
   {webLogin&&<div className="mail-web-login">
    <button type="button" className="mail-primary" disabled={busy||!!flow} onClick={()=>void login()}>{uiText('网页登录')}</button>
    <p>{uiText('在所选主机打开 {0} 官网。主机已登录时可直接使用，请仅在信任的主机上操作。',webmailNames[webProvider])}</p>
   </div>}
   {!webLogin&&webProvider&&canConnect&&!(initial&&provider==='qq')&&<p className="mail-muted">{uiText('连接后，主机在线时会自动收信。写信和回复也无需打开官网。')}</p>}
   {!webProvider&&preset?.help&&<p className="mail-muted">{preset.help}</p>}
   {error&&<p role="alert">{uiText(error)}</p>}
   {reconnectAccountId&&<p>{uiText('请用 {0} 重新授权。已有邮件、草稿和 Agent 权限会保留。',address)}</p>}
   {canConnect&&(webLogin
    ?<details key={provider} className="mail-alternate"><summary>{uiText('高级设置 · 连接邮件客户端')}</summary>{credentialsNote}{protocol}</details>
    :protocol)}
   {external&&(canConnect
    ?<details key={provider} className="mail-alternate"><summary>{uiText('网页登录（备用）')}</summary>{external}</details>
    :external)}
   {((!capabilities?.canConfigure&&!connectWeb)||(initial&&(!capabilities?.canConfigure||!preset)))&&<p>{uiText('当前主机尚不支持在此管理邮箱连接，请更新主机后重试。')}</p>}
 </section></div>;
}
