import type {WebsiteLogin} from './web-password-crypto.js';

/** Runs in a website's isolated main frame, or its script-free local replica. */
export function websiteLoginForm(action:'target'|'field'|'autofill'|'probe'|'read'|'fill'|'arm'|'intent',origin:string,login?:WebsiteLogin,replica=false,onSubmit?:(login:WebsiteLogin)=>void,onIntent?:()=>void){
  if(!replica){
    const url=new URL(location.href);
    if(window!==window.top||url.protocol!=='https:'||url.origin!==origin||url.username||url.password)return null;
  }
  function allowed(form:HTMLFormElement){
    // Image submitters, including controls outside a form, are absent from form.elements.
    const images=Array.from(document.querySelectorAll<HTMLInputElement>('input[type="image" i]')).filter(el=>el.form===form);
    const controls=[...Array.from(form.elements),...images];
    // A live form defaults to GET even when no action is set. The script-free
    // replica omits submission attributes and always requires a live-page probe.
    if((!replica||form.hasAttribute('method'))&&form.getAttribute('method')?.toLowerCase()!=='post'||
      controls.some(el=>el.hasAttribute('formmethod')&&el.getAttribute('formmethod')?.toLowerCase()!=='post'))return false;
    const destinations=[form.getAttribute('action'),...controls.map(el=>el.getAttribute('formaction'))];
    try{return destinations.every(value=>{
      if(!value)return true;
      const url=new URL(value,document.baseURI);
      return url.origin===origin&&!url.username&&!url.password;
    });}catch{return false;}
  }
  function visible(el:HTMLInputElement){
    if(el.matches(':disabled')||el.readOnly||el.closest('[hidden],[inert]')||!el.getClientRects().length||getComputedStyle(el).visibility!=='visible')return false;
    for(let parent:HTMLElement|null=el;parent;parent=parent.parentElement)if(getComputedStyle(parent).opacity==='0')return false;
    return true;
  }
  function verification(input:HTMLInputElement){
    return /(?:new-password|one-time-code|cc-)/i.test(input.autocomplete)||
      /(?:^|[ _-])(?:otp|totp|captcha|verification[-_ ]?code|sms[-_ ]?code|security[-_ ]?code|cvv|cvc)(?:$|[ _-])/i.test(input.name+' '+input.id);
  }
  function challenge(input:HTMLInputElement){
    // Replicas may omit autocomplete or name. Check labels, never input values.
    const hint=[input.id,input.name,input.className,input.placeholder,input.getAttribute('aria-label')].join(' ');
    return verification(input)||/(?:^|[ _-])(?:t?otp|mfa|2fa)(?:[ _-]?(?:code|input))?(?:$|[ _-])|captcha|one-time-code|(?:verification|sms|security)[ _-]?code|验证码|校验码|动态码|二次验证/i.test(hint);
  }
  function identify(form:HTMLFormElement){
    if(!allowed(form))return;
    const inputs=Array.from(form.elements).filter((el):el is HTMLInputElement=>el instanceof HTMLInputElement&&el.getRootNode()===document&&visible(el));
    // Recheck on the trusted submit event in case a challenge appeared after arming.
    if((action==='target'||action==='autofill'||action==='field'||action==='arm'||action==='intent'||action==='probe')&&inputs.some(challenge))return;
    const passwords=inputs.filter(input=>input.type==='password');
    if(passwords.length!==1||verification(passwords[0]))return;
    const password=passwords[0],names=inputs.slice(0,inputs.indexOf(password)).filter(input=>['text','email','tel'].includes(input.type)&&!verification(input));
    const tagged=names.filter(input=>input.autocomplete.split(/\s+/).includes('username'));
    const username=tagged.length===1?tagged[0]:names.length===1?names[0]:undefined;
    if(username)return {form,username,password};
  }
  const matches=Array.from(document.forms,identify).filter(pair=>!!pair);
  const fields=matches.find(pair=>pair.username===document.activeElement||pair.password===document.activeElement)??(matches.length===1?matches[0]:null);
  if(!fields)return null;
  const {form,username,password}=fields;
  if(action==='target')return replica?null:fields;
  if(action==='field')return document.activeElement===username||document.activeElement===password;
  if(action==='probe')return true;
  if(action==='read')return {username:username.value,password:password.value};
  if(action==='arm'&&onSubmit||action==='intent'&&onIntent){
    // Only a trusted submission of this same eligible form can provide a login.
    const stop=new AbortController(),options={capture:true,signal:stop.signal};
    const timer=setTimeout(()=>stop.abort(),90000);
    stop.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
    function submitted(event:Event){
      if(!event.isTrusted||!form.isConnected||form.querySelector(':invalid'))return;
      const current=identify(form);
      if(current?.username!==username||current.password!==password)return;
      if(event.type==='keydown'){if((event as KeyboardEvent).isComposing||(event as KeyboardEvent).key!=='Enter'||event.target!==username&&event.target!==password)return;}
      else if(event.type==='submit'){
        if(event.target!==form)return;
      }else {
        const target=event.target instanceof Element?event.target.closest('button,input'):null;
        if(!(target instanceof HTMLButtonElement||target instanceof HTMLInputElement)||target.form!==form||!['submit','image'].includes(target.type))return;
      }
      if(action==='intent'){
        stop.abort();onIntent!();return;
      }
      if(!username.value||!password.value)return;
      stop.abort();onSubmit!({username:username.value,password:password.value});
    }
    const events=action==='intent'&&!replica?['submit']:['click','keydown',...(replica?['touchend']:[])];
    for(const name of events)document.addEventListener(name,submitted,options);
    window.addEventListener('pagehide',()=>stop.abort(),{once:true,signal:stop.signal});
    return ()=>stop.abort();
  }
  if(action==='autofill'){
    if(replica||!login||document.activeElement!==username&&document.activeElement!==password||
       password.value||username.value&&username.value!==login.username)return null;
  }else if(action!=='fill')return null;
  if(!login?.username||!login.password)return null;
  const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!;
  set.call(username,login.username);set.call(password,login.password);
  for(const input of [username,password]){
    input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));
  }
  return true;
}
