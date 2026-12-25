import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {changeVaultPassword} from '../src/shared/web-password-crypto';
import {openPersonalKeyring} from '../src/shared/personal-keyring';
import type {WebPasswordStatus,WebPasswordOperation} from '../src/shared/web-passwords';
import {it,expect} from 'vitest';import {generateKeyPairSync,randomUUID} from 'node:crypto';import {createServer} from 'vite';import {chromium,type Page} from 'playwright-core';import {mkdirSync} from 'node:fs';import {controlHttpFixture,jsonRequest} from './helpers/credential-control-fixture';
const password='fixture-management-passphrase';
it.each([390,1280])('revokes an existing trusted device after upgrading from the previous client at %i px with real browser cryptography and host routes',async width=>{
 const f=await controlHttpFixture(),vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 const keyring=new BrainWebPasswords(f.root,f.binding.accountId,f.binding.brainId);
 try{
  const bodyCanaries:string[]=[];let tamperChallenge=false;const substitutedKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'pem'}).toString();
  const open=async(name:string,local=false)=>{const context=await browser.newContext({viewport:{width,height:1000}}),page=await context.newPage();page.setDefaultTimeout(12000);const paired=local?null:f.terminal(name);
   await page.route('**/api/**',async route=>{const req=route.request(),url=new URL(req.url());if(req.postData())bodyCanaries.push(req.postData()!);const response=await jsonRequest((local?f.localBase:f.remoteBase)+url.pathname+url.search,req.method(),local?f.localHeaders:paired!.headers,req.postData()?req.postDataJSON():undefined);if(tamperChallenge&&url.pathname.endsWith('/mutate')&&req.postData()&&req.postDataJSON().action==='provision-challenge'&&response.status===200)response.value.publicKey=substitutedKey;await route.fulfill({status:response.status,json:response.value});});
   await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as any).port+'/tests/fixtures/credential-control-legacy.html'+(local?'?local=1':''));await page.getByRole('heading',{name:'跨设备凭据管理',exact:true}).waitFor();return page;};
  const oldId=randomUUID();
  f.records.set(oldId,{id:oldId,kind:'api',provider:'github',resource:'fixture/repository',name:'Mobile API',purpose:'fixture',agentEnabled:false,delegationOnly:true,password:'previous-fixture-value',updatedAt:new Date().toISOString()});
  const local=await open('Host',true),phone=await open('Phone'),laptop=await open('Laptop');
  const enroll=async(page:Page,name:string,role:'manager'|'executor')=>{await page.getByLabel('终端名称',{exact:true}).fill(name);await page.getByLabel('终端权限',{exact:true}).selectOption(role);await page.getByLabel('设置本终端管理口令',{exact:true}).fill(password);await page.getByRole('checkbox',{name:'我将对照主机核对码，并由已信任终端批准登记'}).check();await page.getByRole('button',{name:'登记本终端',exact:true}).click();await page.getByText('当前终端：'+name+' · 等待批准',{exact:true}).waitFor();};
  const reauth=async(page:Page)=>page.getByLabel('本次操作的终端管理口令',{exact:true}).fill(password);
  const refresh=async(page:Page)=>page.getByRole('button',{name:'刷新授权',exact:true}).click();
  await enroll(phone,'Phone','manager');await refresh(local);await local.getByText('终端登记与撤销',{exact:true}).click();await local.getByRole('button',{name:'核对后在主机批准 Phone',exact:true}).click();await refresh(phone);await phone.getByText('当前终端：Phone · 已信任',{exact:true}).waitFor();
  await phone.getByRole('button',{name:'加载旧主机凭据'}).click();await phone.getByRole('button',{name:'替换 Mobile API',exact:true}).click();await phone.getByRole('checkbox',{name:/启用代用能力/}).check();await phone.getByLabel('凭据显示名称',{exact:true}).fill('Mobile API');await phone.getByLabel('GitHub 仓库',{exact:true}).fill('fixture/repository');await phone.getByLabel('新凭据原文',{exact:true}).fill('synthetic-browser-control-secret');tamperChallenge=true;await reauth(phone);await phone.getByRole('button',{name:'加密保存到主机',exact:true}).click();await phone.getByText('主机签名不匹配，请停止操作并在主机核对登记。',{exact:true}).waitFor();expect(f.records.get(oldId)?.password).toBe('previous-fixture-value');expect(await phone.getByLabel('新凭据原文',{exact:true}).inputValue()).toBe('');tamperChallenge=false;await phone.getByLabel('新凭据原文',{exact:true}).fill('synthetic-browser-control-secret');await reauth(phone);await phone.getByRole('button',{name:'加密保存到主机',exact:true}).click();await phone.getByText('已加密保存到本账号的主机。',{exact:true}).waitFor();expect([...f.records.values()][0].password).toBe('synthetic-browser-control-secret');
  await enroll(laptop,'Laptop','executor');await refresh(phone);await phone.getByText('终端登记与撤销',{exact:true}).click();await reauth(phone);await phone.getByRole('button',{name:'核对后批准 Laptop',exact:true}).click();await refresh(laptop);await laptop.getByText('当前终端：Laptop · 已信任',{exact:true}).waitFor();expect(await laptop.getByRole('button',{name:'远程录入凭据',exact:true}).count()).toBe(0);
  await laptop.getByRole('button',{name:'加载旧主机凭据'}).click();
  const id=[...f.records.keys()][0];await laptop.getByLabel('申请使用的凭据',{exact:true}).selectOption(id);await laptop.getByLabel('所属项目',{exact:true}).selectOption(f.project.id);await laptop.getByLabel('所属会话',{exact:true}).selectOption(f.session.id);await reauth(laptop);await laptop.getByRole('button',{name:'申请限时使用',exact:true}).click();await laptop.getByText('已提交使用请求，请在审批终端批准后执行。',{exact:true}).waitFor();
  await refresh(phone);await reauth(phone);await phone.getByRole('button',{name:'仅本次请求允许',exact:true}).click();await refresh(laptop);await reauth(laptop);await laptop.getByRole('button',{name:'执行已授权操作',exact:true}).click();await laptop.getByText('最近一次代用结果',{exact:true}).waitFor();expect(await laptop.locator('pre.credential-result').innerText()).toContain('Fixture issue');expect(f.calls()).toBe(1);
  const phrase='fixture-personal-keyring';
  const upgrade=async(page:Page,first=false)=>{
   await page.exposeFunction('fixtureKeyring',(op:unknown)=>{
    if((op as {action?:string})?.action==='agent-access'){
     expect(op).toEqual({action:'agent-access',input:{action:'status',sudo:true,continuous:true}});
     return {paused:f.vault.control.paused,continuous:true,hostEnabled:false,hostSupported:true,grants:[]};
    }
    return keyring.dispatch(op);
   });
   await page.addInitScript(binding=>{
    (window as any).cloustraPersonalKeyring={
     connect:async()=>({binding,owner:'test-owner',handle:'synthetic'}),
     send:async(_:string,op:unknown)=>op===null?true:(window as any).fixtureKeyring(op),
    };
   },f.binding);
   const url=new URL(page.url());
   url.pathname='/tests/fixtures/credential-vault.html';
   await page.goto(url.href);
   const click=(name:string)=>page.getByRole('button',{name,exact:true}).click();
   await page.getByLabel('密码库口令',{exact:true}).fill(phrase);
   if(first)await page.getByLabel('确认口令',{exact:true}).fill(phrase);
   await click(first?'创建并解锁':'解锁');
   await page.getByRole('button',{name:'使用记录',exact:true}).waitFor();
   for(const name of ['更多设置','大模型','主机控制','旧主机凭据','出行服务']){
    expect(await page.getByRole('button',{name,exact:true}).count()).toBe(0);
   }
   return click;
  };
  const click=await upgrade(phone,true);
  await click('使用记录');
  await phone.getByRole('heading',{name:'主机使用记录',exact:true}).waitFor();
  await phone.getByText('撤销旧授权',{exact:true}).click();
  for(const label of ['终端权限','设置本终端管理口令','申请使用的凭据']){
   expect(await phone.getByLabel(label,{exact:true}).count()).toBe(0);
  }
  const terminal=phone.getByLabel('原终端管理口令',{exact:true});
  await terminal.fill(password);
  phone.once('dialog',d=>void d.accept());
  await click('撤销终端 Laptop');
  await phone.getByText('已撤销旧授权。',{exact:true}).waitFor();
  expect(await terminal.inputValue()).toBe('');
  await refresh(laptop);
  await laptop.getByText('当前终端：Laptop · 已撤销',{exact:true}).waitFor();
  const reads:string[]=[];
  local.on('request',request=>{
   const url=new URL(request.url());
   if(url.pathname==='/api/credentials')reads.push(url.search);
  });
  const host=await upgrade(local);
  expect(reads).toEqual([]);
  await host('使用记录');
  await local.getByRole('heading',{name:'主机使用记录',exact:true}).waitFor();
  expect(await local.getByRole('group',{name:'其他设置'}).count()).toBe(0);
  expect(await local.getByLabel('保存的 Mac 登录密码').count()).toBe(0);
  for(const paused of [true,false]){
   local.once('dialog',d=>void d.accept());
   await host(paused?'暂停主机代用':'恢复主机代用');
   await local.getByRole('button',{name:paused?'恢复主机代用':'暂停主机代用',exact:true}).waitFor();
   expect(f.vault.control.paused).toBe(paused);
  }
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every(query=>query==='?personal=1')).toBe(true);
  expect(bodyCanaries.join('\n')).not.toContain(phrase);
  expect(bodyCanaries.join('\n')).not.toContain('synthetic-browser-control-secret');expect(bodyCanaries.join('\n')).not.toContain(password);
  for(const page of [phone,laptop]){expect(await page.locator('body').innerText()).not.toContain('synthetic-browser-control-secret');expect(await page.evaluate(()=>JSON.stringify({localStorage,sessionStorage}))).not.toContain('synthetic-browser-control-secret');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
  mkdirSync('.local/credential-verification',{recursive:true});await phone.screenshot({path:'.local/credential-verification/phone-'+width+'.png',fullPage:true});
 }finally{await browser.close();await vite.close();keyring.close();await f.close();}
},90000);

it('keeps a personal approval read-only and bound to the original request after a vault password change',async()=>{
 const f=await controlHttpFixture(),{binding}=f;
 const db=new BrainWebPasswords(f.root,binding.accountId,binding.brainId);
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const initial='synthetic previous phrase',phrase='synthetic updated phrase';
  const status=()=>db.dispatch({action:'status'}) as WebPasswordStatus;
  const send=async(op:WebPasswordOperation)=>db.dispatch(op);
  const ring=await openPersonalKeyring(binding,status(),initial,send);
  await ring.save({kind:'api',target:'https://api.deepseek.com',name:'Synthetic API',username:'',password:'test-only-secret'});
  const [row]=await ring.list();
  await changeVaultPassword(binding,status(),initial,phrase,send);
  await vite.listen();
  const page=await browser.newPage(),reads:string[]=[];
  await page.route('**/api/**',async route=>{
   const req=route.request(),url=new URL(req.url());
   const reply=await jsonRequest(f.localBase+url.pathname+url.search,req.method(),f.localHeaders,req.postData()?req.postDataJSON():undefined);
   await route.fulfill({status:reply.status,json:reply.value});
  });
  await page.exposeFunction('readKeyring',(op:WebPasswordOperation)=>{
   reads.push(op.action);
   if(op.action!=='list'&&op.action!=='status')throw Error('Only vault reads are allowed');
   return send(op);
  });
  await page.addInitScript(binding=>{
   (window as any).cloustraPersonalKeyring={connect:async()=>({binding,owner:'test-owner',handle:'synthetic'}),
    send:async(_:string,op:unknown)=>op===null?true:(window as any).readKeyring(op)};
  },binding);
  const port=(vite.httpServer!.address() as {port:number}).port;
  await page.goto('http://127.0.0.1:'+port+'/tests/fixtures/credential-control-legacy.html?local=1');
  await page.evaluate("import('/src/client/credential-control-api.ts').then(api=>{window.fixtureControl=api;})");
  const result=await page.evaluate(async({binding,row,password,phrase,projectId,sessionId})=>{
   const api=(window as any).fixtureControl;
   await api.enrollCredentialTerminal('Synthetic manager',password,await api.controlCatalog());
   await api.controlRequest('/approve-local',{deviceId:api.readCredentialTerminal().deviceId});
   const key=await api.unlockCredentialTerminal(password);
   const {id}=await api.linkPersonalCredential(row,key,binding,async()=>{});
   const {requestId}=await api.credentialMutate('request',{credentialId:id,projectId,sessionId,
    operation:{kind:'api',operation:'deepseek-models'}},key);
   const pending=(await api.controlCatalog()).requests.find((r:{id:string})=>r.id===requestId);
   await api.approvePersonalCredential(pending,{id,name:row.name,kind:'api',provider:'deepseek'},phrase,key,()=>{});
   const approved=(await api.controlCatalog()).requests.find((r:{id:string})=>r.id===requestId);
   return {status:approved.status,remaining:approved.remaining};
  },{binding,row,password,phrase,projectId:f.project.id,sessionId:f.session.id});
  expect(result).toEqual({status:'approved',remaining:1});
  expect([...new Set(reads)].sort()).toEqual(['list','status']);
  expect(f.calls()).toBe(0);
 }finally{await browser.close();await vite.close();db.close();await f.close();}
},30000);
