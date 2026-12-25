import {websiteLoginForm} from '../../src/shared/website-login-form';
import {createFormOffer,fillRequest,openWebsiteFill,type FillScope} from '../../src/shared/website-fill';

type Target={form:HTMLFormElement;username:HTMLInputElement;password:HTMLInputElement};
// The task bridge has no selector, input text, read or submit operation.
// Only the top document's isolated preload holds the single-use private key.
function loginTarget(origin:string){
 if(window!==window.top||window.origin!==origin||location.origin!==origin||!window.isSecureContext||
    document.querySelector('iframe,frame,object,embed,input[autocomplete~="one-time-code" i],input[name*="otp" i],[id*="captcha" i],[class*="captcha" i],[data-sitekey],base[target],[formtarget]')||
    document.querySelectorAll('input[type="password" i]').length!==1||
    /验证码|校验码|动态码|二次验证|captcha|one.time (?:pass|code)|verification code|security code/i.test(document.body?.innerText??''))return;
 const fields=websiteLoginForm('target',origin) as Target|null;
 if(!fields)return;
 const {form,username,password}=fields;
 const hints=[form.id,form.action,form.getAttribute('aria-label'),password.name,password.id].join(' ');
 if(username.value||password.value||form.hasAttribute('target')||/(?:sign[-_ ]?up|register|reset[-_ ]?password|change[-_ ]?password|new[-_ ]?password)/i.test(hints)||
    Array.from(form.elements).some(el=>el instanceof HTMLTextAreaElement||
     el!==username&&el!==password&&el instanceof HTMLInputElement&&!['hidden','button','submit','image','reset','checkbox','radio'].includes(el.type)))return;
 return fields;
}
type Pair=Target&{url:string;action:string};
function matches(pair:Pair,origin:string){
 const current=loginTarget(origin);
 return current?.form===pair.form&&current.username===pair.username&&current.password===pair.password&&
  location.href===pair.url&&current.form.action===pair.action;
}
export function taskWebsiteForm(){
 let waiting:{pair:Pair;scope:FillScope;ticket:string;key:CryptoKey;expires:number}|undefined;
 window.addEventListener('pagehide',()=>{waiting=undefined;});
 return async(raw:unknown)=>{
  const request=fillRequest.parse(raw),prior=waiting;
  waiting=undefined;
  if(request.action==='prepare'){
   const target=loginTarget(request.origin);
   if(!target)return false;
   const pair={...target,url:location.href,action:target.form.action};
   const {offer,privateKey}=await createFormOffer();
   if(!matches(pair,request.origin))return false;
   waiting={pair,scope:request,ticket:offer.ticket,key:privateKey,expires:Date.now()+20000};
   return offer;
  }
  if(!prior||request.ticket!==prior.ticket||prior.scope.origin!==request.origin||prior.scope.tabId!==request.tabId||
     prior.scope.documentId!==request.documentId||prior.scope.leaseId!==request.leaseId||prior.expires<=Date.now())return false;
  const login=await openWebsiteFill(prior.key,request);
  if(prior.expires<=Date.now()||!matches(prior.pair,request.origin))return false;
  const {username,password}=prior.pair;
  // Do not dispatch input/change events, synthesize keystrokes, focus or click:
  // a page handler could submit the form before its owner has reviewed it.
  const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!;
  set.call(username,login.username);
  set.call(password,login.password);
  if(username.value!==login.username||password.value!==login.password){
   set.call(username,'');set.call(password,'');return false;
  }
  return true;
 };
}
