window.createAccountPicker=function(send){
 const shellText=window.shellText??(source=>source);
 const $=id=>document.getElementById(id);let mode='login',firstSend=false;
 function activationHelp(stage){
  if(stage==='sent')return shellText('请查收注册邮箱，输入最新邮件中的 6 位验证码。有效期以邮件为准。未收到时请检查垃圾邮件，60 秒后可重发。');
  if(stage==='sending')return shellText('正在投递验证码。请查收注册邮箱，60 秒后可重发。');
  if(stage==='failed')return shellText('验证码暂未发出，登记已保留。请稍后重发，无需再次注册。');
  if(stage==='expired')return shellText('验证码已过期，请重新发送。');
  if(stage==='locked')return shellText('验证码输入错误次数过多，请重新发送。');
  if(stage==='ready')return shellText('点击「发送验证码」，然后到注册邮箱查收 6 位验证码。');
  return shellText('邮箱验证码服务暂不可用。登记已保留，请稍后再试。');
 }
 const modes=['login','register','recover'];
 function selectMode(next){
  mode=next;
  $('account-signup-help').hidden=mode!=='register';
  for(const value of modes)$('account-'+value).ariaPressed=String(value===mode);
  $('account-submit').textContent=mode==='login'?shellText('登录'):mode==='register'?shellText('注册帐号'):shellText('恢复帐号');
  $('account-recovery-input').hidden=mode!=='recover';
  $('account-username').type=mode==='register'?'email':'text';
  $('account-identifier-label').textContent=mode==='register'?shellText('邮箱'):shellText('邮箱（原帐号可用用户名）');
  $('account-password').autocomplete=mode==='login'?'current-password':'new-password';
 }
 for(const value of modes)$('account-'+value).onclick=()=>selectMode(value);
 selectMode('login');
 $('account-form').onsubmit=async event=>{event.preventDefault();const button=$('account-submit');button.disabled=true;
  try{const ok=await send('account-login',{action:mode,username:$('account-username').value.trim(),password:$('account-password').value,recoveryCode:$('account-recovery-code').value.trim()});if(ok){$('account-password').value='';$('account-recovery-code').value='';$('account-invitation-code').value='';}}finally{button.disabled=false;}
 };
 $('account-resend').onclick=async()=>{
  const button=$('account-resend'),first=firstSend;button.disabled=true;$('account-resend-status').textContent='';
  try{if(await send('account-resend',{})){$('account-invitation-code').value='';$('account-resend-status').textContent=first?shellText('验证码已发送。'):shellText('验证码已重新发送。');}}
  finally{button.disabled=false;}
 };
 $('account-activation-form').onsubmit=async event=>{event.preventDefault();const button=event.currentTarget.querySelector('button');button.disabled=true;try{if(await send('account-activate',{code:$('account-invitation-code').value.trim()}))$('account-invitation-code').value='';}finally{button.disabled=false;}};
 $('account-bind-form').onsubmit=async event=>{event.preventDefault();const button=event.currentTarget.querySelector('button');button.disabled=true;try{if(await send('account-email',{email:$('account-bind-email').value.trim(),password:$('account-bind-password').value})){$('account-bind-password').value='';$('account-bind-email').value='';}}finally{button.disabled=false;}};
 $('account-logout').onclick=()=>send('account-logout');$('account-link').onclick=()=>send('account-link');$('account-refresh').onclick=()=>send('account-refresh');$('account-saved').onclick=()=>send('account-recovery-saved');
 let language;
 return {render(state){
  if(language!==state.language){language=state.language;selectMode(mode);}
  const account=state.account??{},logged=!!account.profile,pending=logged&&account.profile.activation==='pending';
  const connection=state.accountConnection;
  const joined=connection?.status==='ready'&&connection.previewReady!==false;
  const retry=logged&&!pending&&state.hasLocalHost&&!joined&&connection?.status!=='connecting';
  const showConnection=logged&&!pending&&!!connection&&!joined;
  const bind=logged&&!account.profile.email;
  $('account-form').hidden=logged;$('account-actions').hidden=!logged;
  $('account-name').textContent=logged?(account.profile.email||account.profile.username):shellText('登录云舱帐号');
  const presence=$('account-presence');presence.hidden=!logged;
  presence.textContent=account.status!=='online'?shellText('帐号服务离线'):pending?shellText('待激活'):shellText('已登录');
  presence.dataset.state=account.status!=='online'?'offline':pending?'waiting':'online';
  $('account-activation-form').hidden=!pending;$('account-bind').hidden=!bind;
  if(!pending)$('account-resend-status').textContent='';
  if(pending){
   const stage=account.profile.emailActivation,input=$('account-invitation-code');
   $('account-activation-help').textContent=activationHelp(stage);
   $('account-activation-label').textContent=stage?shellText('邮箱验证码'):shellText('激活码');
   $('account-resend').hidden=!stage;
   firstSend=stage==='ready';
   $('account-resend').textContent=firstSend?shellText('发送验证码'):shellText('重新发送验证码');
   input.inputMode=stage?'numeric':'text';input.maxLength=stage?6:64;input.autocomplete=stage?'one-time-code':'off';
  }
  $('account-link').hidden=!retry;$('account-link').disabled=connection?.status==='connecting';
  $('account-connection-status').hidden=!showConnection;$('account-connection-status').textContent=shellText(connection?.message||'');
  $('account-secret').hidden=!state.accountRecovery;$('account-secret-code').textContent=state.accountRecovery||'';
  $('picker-account').hidden=logged&&!pending&&!bind&&!retry&&!showConnection&&!state.accountRecovery;
 }};
};
