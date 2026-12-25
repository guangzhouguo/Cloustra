import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

function setup(){
 const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,{value:'',hidden:false,dataset:{}});return elements.get(id);};
 const window={};runInNewContext(readFileSync(new URL('../account-picker.js',import.meta.url),'utf8'),{window,document:{getElementById:get}});
 const sent=[],picker=window.createAccountPicker((...args)=>sent.push(args));
 return {get,sent,picker};
}

test('uses the latest registration email for the lifetime even when connected to an older hub',()=>{
 const {get,picker}=setup();
 picker.render({hasLocalHost:true,account:{profile:{username:'owner',activation:'pending',emailActivation:'sent'},status:'online'}});
 const help=get('account-activation-help').textContent;
 assert.match(help,/最新邮件/);
 assert.doesNotMatch(help,/\d+\s*分钟/);
 assert.equal(get('account-resend').hidden,false);
});

test('a connected account with a failed preview retains the local retry action',()=>{
 const {get,sent,picker}=setup();
 assert.equal(get('account-login').ariaPressed,'true');
 get('account-register').onclick();
 assert.equal(get('account-login').ariaPressed,'false');
 assert.equal(get('account-register').ariaPressed,'true');
 assert.equal(get('account-submit').textContent,'注册帐号');
 const state={hasLocalHost:true,account:{profile:{username:'owner',activation:'active'},status:'online'},accountConnection:{status:'ready',previewReady:false,message:'开发预览准备未完成'}};
 picker.render(state);assert.equal(get('account-link').hidden,false);assert.equal(get('account-link').disabled,false);
 get('account-link').onclick();assert.deepEqual(sent,[['account-link']]);
 picker.render({...state,accountConnection:{status:'ready'}});assert.equal(get('account-link').hidden,true);
 picker.render({...state,account:{...state.account,profile:{username:'owner',activation:'pending'}}});assert.equal(get('account-link').hidden,true);
});

test('keeps the configured service out of every device space form and login request',async()=>{
 const html=readFileSync(new URL('../shell.html',import.meta.url),'utf8');
 assert.doesNotMatch(html,/account-(?:server|origin)|帐号服务设置|帐号专属邀请码/);
 const {get,picker,sent}=setup();
 picker.render({account:{origin:'https://configured.example'}});
 for(const action of ['register','recover','login']){
  get('account-'+action).onclick();
  assert.equal(get('account-signup-help').hidden,action!=='register');
  await get('account-form').onsubmit({preventDefault(){}});
  assert.equal(sent.at(-1)[1].action,action);
  assert.equal(Object.hasOwn(sent.at(-1)[1],'origin'),false);
 }
});

test('distinguishes a legacy service, an unsent registration and a delivered challenge',()=>{
 const {get,picker}=setup();
 for(const [stage,help] of [[undefined,/暂不可用/],['ready',/发送验证码/],['failed',/暂未发出/],['sent',/注册邮箱/]]){
  picker.render({account:{profile:{email:'example@example.org',activation:'pending',emailActivation:stage},status:'online'}});
  assert.match(get('account-activation-help').textContent,help);
  assert.doesNotMatch(get('account-activation-help').textContent,/维护者|邀请码/);
  assert.equal(get('account-resend').hidden,!stage);
  if(stage)assert.equal(get('account-activation-label').textContent,'邮箱验证码');
  if(stage==='ready')assert.equal(get('account-resend').textContent,'发送验证码');
 }
});
