import {it,expect} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {createServer} from 'vite';
import {chromium,type Page,type Route} from 'playwright-core';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {KeyringAccess} from '../src/server/credential-vault/keyring-access';
import {agentAccessOperation} from '../src/shared/website-password-transport';

const phrase='fixture keyring phrase';
function controls(page:Page){
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const click=(name:string)=>button(name).click();
 const field=(name:string)=>page.getByLabel(name,{exact:true});
 const fill=(name:string,value:string)=>field(name).fill(value);
 const lock=async()=>{
  await click('锁定');
  await field('密码库口令').waitFor();
  expect(await field('密码库口令').inputValue()).toBe('');
  for(const name of ['返回','关闭','添加账号','更多设置','查看密码'])expect(await button(name).count()).toBe(0);
 };
 const unlock=async()=>{
  await fill('密码库口令',phrase);await click('解锁');
  await button('锁定').waitFor();
 };
 const add=async(kind:'ssh'|'tencent')=>{
  await field('个人记录分类').selectOption('all');
  await click('添加账号');
  const type=field('类型');
  if(kind==='tencent')expect(await type.locator('option[value="tencent"]').textContent()).toBe('腾讯云 SSH');
  await type.selectOption(kind);
  expect(await type.inputValue()).toBe(kind);
 };
 return {page,click,button,field,fill,lock,unlock,add};
}

type Fixture=ReturnType<typeof controls>&{
 grants:()=>ReturnType<KeyringAccess['list']>;
 hostEnabled:()=>boolean;
 matchesSecret:(id:string,expected:string)=>boolean;
 apiCalls:string[];
};
type Handler=(route:Route,keeperDigest:string)=>Promise<void>;
type PrivateTerms={secrets:string[];metadata:string[]};
async function withVault(width:number,exercise:(fixture:Fixture)=>Promise<PrivateTerms|void>,api?:Handler,device?:'air'|'mini'|'linux'|'legacy'|'remote'){
 const dir=await mkdtemp(join(tmpdir(),'personal-ssh-ui-'));
 const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
 const owner=JSON.stringify([binding.accountId,binding.brainId]);
 const keeperDigest=createHash('sha256').update(owner).digest('hex');
 const db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
 const policy=new DatabaseSync(':memory:');
 policy.exec('CREATE TABLE objects(kind TEXT, id TEXT, data TEXT, PRIMARY KEY(kind,id))');
 let sealedKey:string|null=null;
 const access=new KeyringAccess(policy,dir,Date.now,device==='linux'?()=>'linux_user':undefined,{
   create:async key=>{sealedKey=key;return 'test';},read:async()=>sealedKey,remove:async()=>{sealedKey=null;},
 });
 const vite=await createServer({server:{host:'127.0.0.1',port:0,watch:null,hmr:false},logLevel:'silent'});
 await vite.listen();
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 const encrypted:string[]=[],agent:string[]=[],apiCalls:string[]=[];
 try{
  const page=await browser.newPage({viewport:{width,height:756}});
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(30000);
  await page.exposeFunction('keyringOperation',(op:unknown)=>{
   const parsed=agentAccessOperation.safeParse(op);
   if(parsed.success){
    agent.push(JSON.stringify(parsed.data.input));
    const input=parsed.data.input;
    if(device==='remote'&&input&&typeof input==='object'&&'action' in input){
     if(input.action==='host-details')return {configured:true,user:'mini-user'};
     if(input.action==='usage')return {usage:[{id:'1',at:new Date().toISOString(),operation:'ssh-run',outcome:'success',credentialId:'test'}]};
    }
    if(device==='legacy'&&input&&typeof input==='object'&&'sudo' in input)throw Error('Legacy status');
    return access.manage(binding,'fixture-session',input,false,device!=='linux');
   }
   encrypted.push(JSON.stringify(op));return db.dispatch(op);
  });
  await page.addInitScript(({binding,device})=>{
   (window as any).cloustraPersonalKeyring={
    connect:async()=>({binding:(window as any).wrongOwner?{...binding,accountId:crypto.randomUUID()}:binding,
      devices:device==='remote'?{remote:true,selected:'Test Mini',selectedBrain:true,brain:'Test Mini'}:device==='mini'?{mac:'Test Mini',brain:'Test Mini',localBrain:true}:device==='air'?{mac:'Test Air',brain:'Test Mini',localBrain:false}:device==='linux'?{brain:'Test Linux'}:undefined,
      owner:'fixture-owner',handle:'synthetic'}),
    send:async(_:string,op:unknown)=>op===null?true:(window as any).keyringOperation(op),
   };
  },{binding,device});
  await page.route('**/api/**',route=>{
   const request=route.request();
   apiCalls.push(request.url()+' '+(request.postData()??''));
   return api?api(route,keeperDigest):route.abort();
  });
  const address=vite.httpServer!.address() as {port:number};
  await page.goto('http://127.0.0.1:'+address.port+'/tests/fixtures/credential-vault.html'+(width>320||api?'?local=1&checkLanguage':'?checkLanguage'));
  const ui=controls(page);
  await ui.field('密码库口令').waitFor();
  expect(await page.locator('dialog').count()).toBe(0);
  for(const name of ['打开个人密码串','返回','关闭','更多设置','旧主机凭据'])expect(await ui.button(name).count()).toBe(0);
  expect(apiCalls).toEqual([]);
  await ui.fill('密码库口令',phrase);await ui.fill('确认口令',phrase);await ui.click('创建并解锁');
  await ui.button('锁定').waitFor();
  if(device!=='air'&&device!=='mini')expect(apiCalls).toEqual([]);
  const terms=await exercise({...ui,grants:()=>access.list(owner),hostEnabled:()=>access.hostEnabled,apiCalls,
   matchesSecret:(id,value)=>access.open(owner,id).password===value});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await ui.lock();
  if(!api)expect(apiCalls).toEqual([]);
  // The agent grant sends destination metadata, but never the password or the unlock phrase.
  const memory=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.body.innerHTML]));
  const secrets=[phrase,...(terms?.secrets??[])];
  for(const value of [...secrets,...(terms?.metadata??[])])expect((encrypted.join('')+memory+apiCalls.join('')).includes(value)).toBe(false);
  for(const value of secrets)expect(agent.join('').includes(value)).toBe(false);
 }finally{
  await browser.close();await vite.close();access.clear();policy.close();db.close();await rm(dir,{recursive:true,force:true});
 }
}

it.each([390,1280])('opens history directly with no legacy or extra settings page at %i px',async width=>{
 await withVault(width,async({page,button,click,apiCalls})=>{
  for(const name of ['更多设置','管理恢复码','刷新','大模型','主机控制','旧主机凭据','出行服务'])
   expect(await button(name).count()).toBe(0);
  expect(apiCalls).toEqual([]);
  await button('修改密码库口令').waitFor();await click('使用记录');
  await page.getByText('暂无本机使用记录。').waitFor();
  await click('返回目录');await button('使用记录').waitFor();
  expect(await page.getByRole('region',{name:'使用记录'}).count()).toBe(0);
 },async(route,keeperDigest)=>{
  const url=new URL(route.request().url());
  if(url.pathname==='/api/credentials/control')
   return route.fulfill({json:{version:1,keeperVerified:true,keeperDigest,local:true,paused:false,devices:[],requests:[],audit:[]}});
  expect(url.searchParams.get('personal')).toBe('1');
  return route.fulfill({json:{records:[],personalIds:[],keeperVerified:true,usage:[],storage:'host-keychain'}});
 });
},90000);

it.each([320,1140])('unlocks directly, grants and withdraws access, and hides the revealed SSH password on blur at %i px',width=>
 withVault(width,async({page,click,button,field,fill,lock,unlock,add,grants,matchesSecret})=>{
  const secret='synthetic SSH secret';
  await page.getByText(/旧主机凭据不会自动导入/).waitFor();
  expect(await page.getByRole('searchbox').count()).toBe(1);
  await add('ssh');await fill('名称','Fixture SSH');await fill('主机','example.invalid');
  await fill('账号','fixture-user');await fill('密码',secret);await click('加密保存');
  await page.getByText('Fixture SSH',{exact:true}).waitFor();
  await lock();
  await fill('密码库口令','incorrect');await click('解锁');await page.getByText(/无法解锁/).waitFor();
  expect(await page.getByText('Fixture SSH',{exact:true}).count()).toBe(0);
  expect(await button('查看密码').count()).toBe(0);
  expect(await page.locator('body').innerText()).not.toContain(secret);
  await unlock();
  const ssh=page.getByRole('article').filter({hasText:'Fixture SSH'});
  await ssh.getByText('密码已保存',{exact:true}).waitFor();
  expect(await ssh.innerText()).not.toMatch(/30 分钟|截止/);
  expect(await ssh.locator('.pk-symbol svg').count()).toBe(1);
  await button('收回').waitFor();
  expect(grants()).toMatchObject([{expiresAt:null}]);
  await ssh.getByText(/已允许 Agent 执行 SSH 命令/).waitFor();
  expect(grants().map(g=>g.record)).toMatchObject([{kind:'ssh',host:'example.invalid',account:'fixture-user',port:22}]);
  const id=grants()[0].record.id;
  expect(matchesSecret(id,secret)).toBe(true);
  await click('收回');
  await expect.poll(()=>button('给 Agent 使用').isEnabled()).toBe(true);
  expect(grants()).toEqual([]);
  expect(()=>matchesSecret(id,secret)).toThrow();
  await lock();await unlock();await button('给 Agent 使用').waitFor();expect(grants()).toEqual([]);
  await click('给 Agent 使用');await button('收回').waitFor();
  expect(grants()).toMatchObject([{expiresAt:null}]);
  expect(await page.locator('body').innerText()).not.toContain(secret);
  expect(await button('查看密码').count()).toBe(0);
  await click('更多操作');await click('查看密码');
  await page.getByText(secret,{exact:true}).waitFor();
  expect(await field('再次输入密码库口令').count()).toBe(0);
  expect(await button('验证并显示').count()).toBe(0);
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await page.getByText(secret,{exact:true}).waitFor({state:'detached'});
  return {secrets:[secret],metadata:['fixture-user','example.invalid']};
 }),90000);

it.each([320,1140])('keeps Tencent Cloud SSH separate from ordinary SSH with the same name after a password update at %i px',width=>
 withVault(width,async({page,click,field,fill,lock,unlock,add})=>{
  const name='腾讯云 SSH',original='synthetic first password',updated='synthetic replacement password';
  const ordinary='ordinary.invalid',otherPassword='synthetic ordinary password',target='tencent.invalid',account='fixture-admin';
  await add('ssh');await fill('名称',name);await fill('主机',ordinary);await fill('账号','fixture-user');
  await fill('密码',otherPassword);await click('加密保存');
  const row=(host:string)=>page.getByRole('article').filter({hasText:host});
  await row(ordinary).waitFor();
  await add('tencent');
  await fill('SSH 主机',target);
  expect(await field('名称').count()).toBe(0);
  expect(await field('端口').inputValue()).toBe('22');
  await fill('账号',account);await fill('密码',original);await click('加密保存');
  const record=row(target);
  await record.getByRole('heading',{name,exact:true}).waitFor();
  expect(await record.innerText()).toContain(account);
  // Only the built-in record has a localized name. A free-form label is user data.
  await field('界面语言').selectOption('en');
  await record.getByRole('heading',{name:'Tencent Cloud SSH',exact:true}).waitFor();
  await row(ordinary).getByRole('heading',{name,exact:true}).waitFor();
  await fill('Search keychain','Tencent Cloud');
  expect(await row(ordinary).count()).toBe(0);
  await record.getByRole('button',{name:'More actions'}).click();
  await record.getByRole('button',{name:'Update password',exact:true}).click();
  await page.getByRole('heading',{name:'Tencent Cloud SSH',exact:true}).waitFor();
  await click('Cancel');
  await fill('Search keychain','');
  await field('Language').selectOption('zh-CN');
  await record.getByRole('button',{name:'更多操作'}).click();
  await record.getByRole('button',{name:'更新密码',exact:true}).click();
  await fill('新密码',updated);await click('确认更新');
  await record.getByRole('button',{name:'更多操作',exact:true}).waitFor();
  await lock();await unlock();
  for(const r of [record,row(ordinary)])await r.getByRole('heading',{name,exact:true}).waitFor();
  expect(await page.locator('body').innerText()).not.toContain(updated);
  await record.getByRole('button',{name:'更多操作'}).click();
  await record.getByRole('button',{name:'查看密码',exact:true}).click();
  await page.getByText(updated,{exact:true}).waitFor();
  expect(await page.locator('body').innerText()).not.toContain(original);
  await lock();await unlock();
  await row(ordinary).getByRole('button',{name:'更多操作'}).click();
  await row(ordinary).getByRole('button',{name:'查看密码',exact:true}).click();
  await page.getByText(otherPassword,{exact:true}).waitFor();
  expect(await page.locator('body').innerText()).not.toContain(updated);
  return {secrets:[original,updated,otherPassword],metadata:[ordinary,target,account]};
 }),90000);

it('keeps the host unlock preference separate from individual grants across keyring locks',()=>
 withVault(390,async({page,hostEnabled,grants,lock,unlock})=>{
  const toggle=page.getByRole('switch',{name:'允许 Agent 解锁主机',exact:true});
  await toggle.waitFor();
  expect(await toggle.isChecked()).toBe(false);expect(hostEnabled()).toBe(false);
  await toggle.click();
  await expect.poll(()=>toggle.isChecked()).toBe(true);
  expect(hostEnabled()).toBe(true);expect(grants()).toEqual([]);
  await lock();
  expect(await toggle.count()).toBe(0);
  await unlock();
  expect(await toggle.isChecked()).toBe(true);
  await toggle.click();
  await expect.poll(()=>toggle.isChecked()).toBe(false);
  expect(hostEnabled()).toBe(false);expect(grants()).toEqual([]);
 }),90000);

it('keeps personal records independent of a locked Linux host and loads history only on demand',async()=>{
 let reads=0,personalReads=0,controls=0;
 await withVault(320,async({page,click,apiCalls})=>{
  expect(apiCalls).toEqual([]);
  await click('使用记录');await page.getByText('暂无跨设备记录。').waitFor();
  expect([personalReads,controls,reads]).toEqual([1,1,0]);
 },async(route,keeperDigest)=>{
  const url=new URL(route.request().url());
  if(url.pathname==='/api/credentials'){
   if(url.searchParams.get('personal')==='1'){
    personalReads++;
    return route.fulfill({json:{storage:'linux-secret-service',keeperVerified:true,personalIds:[],records:[],usage:[]}});
   }
   if(!reads++)return route.fulfill({status:503,json:{error:'请先解锁系统密钥环。'}});
   return route.fulfill({json:{storage:'linux-secret-service',keeperVerified:true,hostUnlock:{configured:false,accessible:false},
    records:[{id:crypto.randomUUID(),kind:'ssh',name:'开发验证',host:'sample.invalid',port:22,account:'sample',purpose:'',
      delegationOnly:true,updatedAt:new Date().toISOString()}],usage:[]}});
  }
  expect(url.pathname).toBe('/api/credentials/control');
  controls++;
  return route.fulfill({json:{version:1,keeperVerified:true,keeperDigest,local:true,paused:false,devices:[],requests:[],audit:[]}});
 });
},90000);

it('requires the matching signed-in owner and local confirmation before claiming the legacy vault',async()=>{
 let claims=0;
 await withVault(375,async({page,click})=>{
  await click('使用记录');
  const action=page.getByRole('button',{name:'核对账号并启用'});
  await page.evaluate(()=>{(window as any).wrongOwner=true;});
  await action.click();await page.getByText(/与这台主机的账号不匹配/).waitFor();
  expect(claims).toBe(0);
  await page.evaluate(()=>{(window as any).wrongOwner=false;});
  page.once('dialog',d=>void d.dismiss());await action.click();
  expect(claims).toBe(0);
  page.once('dialog',d=>{expect(d.message()).toContain('fixture-owner');void d.accept();});
  await action.click();
  await page.getByText(/已绑定到当前主机/).waitFor();
  expect(claims).toBe(1);expect(await action.count()).toBe(0);
 },async(route,keeperDigest)=>{
  const req=route.request();
  if(req.method()==='POST'){
   expect(new URL(req.url()).pathname).toBe('/api/credentials/claim');
   expect(req.postDataJSON()).toEqual({keeperDigest});claims++;
   return route.fulfill({json:{claimed:true}});
  }
  if(!claims)return route.fulfill({status:409,json:{code:'KEEPER_CLAIM_REQUIRED',keeperDigest,error:'核对归属'}});
  if(new URL(req.url()).pathname==='/api/credentials/control')return route.fulfill({json:{version:1,keeperVerified:true,keeperDigest,local:true,paused:false,devices:[],requests:[],audit:[]}});
  return route.fulfill({json:{records:[],personalIds:[],keeperVerified:true,storage:'linux-secret-service',hostUnlock:{configured:false,accessible:false},usage:[]}});
 });
},90000);

it.each([320,960])('shows the saved Mac credential before editing and keeps changes explicit at %i px',async width=>{
 const {publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const writes:string[]=[];
 let saved=true;
 await withVault(width,async({page,click,field,button,hostEnabled})=>{
  const row=page.locator('article').filter({has:page.getByRole('heading',{name:'解锁主机 · Test Mini'})});
  await row.getByText('解锁密码已保存',{exact:true}).waitFor();
  await row.getByText('已授权 Agent 解锁',{exact:true}).waitFor();
  await row.getByText(/mac-user/).waitFor();
  expect(await row.locator('input').count()).toBe(0);
  expect(await row.getByRole('switch').count()).toBe(1);
  expect(await button('更新密码').count()).toBe(0);
  await row.getByRole('button',{name:'管理解锁密码'}).click();
  expect(await page.getByRole('heading',{name:/解锁本机/}).count()).toBe(0);
  const secret='synthetic-mac-update';
  await click('更新密码');
  expect(await button('保存').isDisabled()).toBe(true);
  const input=field('Mac 登录密码');
  await input.fill(secret);
  const [save,cancel]=await Promise.all([button('保存').boundingBox(),button('取消').boundingBox()]);
  expect(save!.y).toBeCloseTo(cancel!.y,0);
  expect(save!.width).toBeLessThan(width/2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await click('取消');
  expect(await row.locator('input').count()).toBe(0);
  await click('更新密码');
  expect(await input.inputValue()).toBe('');
  await input.fill(secret);
  await click('管理解锁密码');
  await click('管理解锁密码');
  await click('更新密码');
  expect(await input.inputValue()).toBe('');
  expect(writes).toEqual([]);
  await input.fill(secret);await click('保存');
  await button('更新密码').waitFor();
  expect(await input.count()).toBe(0);
  expect(writes).toEqual(['challenge','remember']);
  await expect.poll(hostEnabled).toBe(true);
  await row.getByRole('switch').click();
  await expect.poll(hostEnabled).toBe(false);
  await click('移除');await click('取消');
  expect(writes).toEqual(['challenge','remember']);
  await click('移除');await click('确认移除');
  await button('设置密码').waitFor();
  await row.getByText('未设置解锁密码',{exact:true}).waitFor();
  expect(writes).toEqual(['challenge','remember','forget']);
  expect(await input.count()).toBe(0);
  expect(hostEnabled()).toBe(false);
  return {secrets:[secret],metadata:[]};
 },async route=>{
  const req=route.request(),action=new URL(req.url()).pathname.split('/').at(-1)!;
  if(req.method()==='POST')writes.push(action);
  if(action==='challenge')return route.fulfill({json:{id:crypto.randomUUID(),publicKey:publicKey.export({type:'spki',format:'pem'}),expiresAt:Date.now()+60000}});
  if(action==='forget')saved=false;
  return route.fulfill({json:{platform:'darwin',state:'unlocked',user:'mac-user',quickUnlockConfigured:saved,accessibility:true,canLock:true,canUnlock:false,detail:''}});
 },'mini');
},90000);

it.each([320,960])('keeps the local Air password independent of the remote Mini unlock grant at %i px',async width=>{
 const {publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const status={platform:'darwin',state:'unlocked',user:'mac-user',accessibility:true,canLock:true,canUnlock:false,detail:''};
 const writes:string[]=[];
 let saved=false;
 await withVault(width,async({page,button,click,fill,hostEnabled,apiCalls})=>{
  expect(await button('管理恢复码').count()).toBe(0);
  expect(await button('刷新').count()).toBe(0);
  await button('使用记录').waitFor();expect(await button('更多设置').count()).toBe(0);
  const air=page.getByRole('article').filter({hasText:'Test Air'});
  const mini=page.getByRole('article').filter({hasText:'Test Mini'});
  await page.getByText(/主机 Test Mini/).waitFor();
  await air.getByRole('heading',{name:'解锁本机 · Test Air'}).waitFor();
  await mini.getByRole('heading',{name:'解锁主机 · Test Mini'}).waitFor();
  await air.getByText('未设置解锁密码').waitFor();
  await air.getByText('mac-user').waitFor();
  expect(await air.getByRole('switch').count()).toBe(0);
  expect(await mini.getByText(/mac-user|解锁密码已保存|未设置解锁密码/).count()).toBe(0);
  await mini.getByText('密码由主机管理').waitFor();
  await mini.getByText('未授权 Agent').waitFor();
  const toggle=mini.getByRole('switch',{name:'允许 Agent 解锁主机 Test Mini'});
  expect(await toggle.innerText()).toBe('给 Agent 使用');
  for(const row of [air,mini]){
   expect(await row.locator('.pk-symbol svg').count()).toBe(1);
   expect(await row.locator('.pk-controls .pk-icon[aria-expanded=false]').count()).toBe(1);
  }
  expect(apiCalls.every(call=>call.endsWith('/api/host-screen/status '))).toBe(true);
  await click('主机解锁详情');
  await mini.getByText('请在 Test Mini 的「账号与密钥」中管理解锁密码。').waitFor();
  expect(await mini.locator('input, .pk-details button').count()).toBe(0);
  await click('管理解锁密码');
  expect(await mini.locator('.pk-details').count()).toBe(0);
  await click('设置密码');
  const secret='synthetic local password';
  await fill('Mac 登录密码',secret);
  await click('保存');
  await page.getByText('解锁密码已保存',{exact:true}).waitFor();
  expect(await page.locator('input[type=password]').count()).toBe(0);
  expect(writes).toEqual(['challenge','remember']);
  expect(hostEnabled()).toBe(false);
  await toggle.click();
  await mini.getByText('已授权 Agent 解锁').waitFor();
  expect(await toggle.innerText()).toBe('收回');
  expect(hostEnabled()).toBe(true);
  await air.getByText('解锁密码已保存').waitFor();
  expect(await mini.getByText(/解锁密码已保存/).count()).toBe(0);
  await toggle.click();
  await mini.getByText('未授权 Agent').waitFor();
  expect(hostEnabled()).toBe(false);
  await air.getByText('解锁密码已保存').waitFor();
  expect(writes).toEqual(['challenge','remember']);
  return {secrets:[secret],metadata:[]};
 },async route=>{
  const req=route.request(),action=new URL(req.url()).pathname.split('/').at(-1)!;
  if(req.method()==='POST')writes.push(action);
  if(action==='challenge'){
   expect(req.postDataJSON()).toEqual({purpose:'remember'});
   return route.fulfill({json:{id:crypto.randomUUID(),publicKey:publicKey.export({type:'spki',format:'pem'}),expiresAt:Date.now()+60000}});
  }
  if(action==='remember')expect(Object.keys(req.postDataJSON()).sort()).toEqual(['challengeId','ciphertext']);
  if(action==='remember')saved=true;
  return route.fulfill({json:{...status,quickUnlockConfigured:saved}});
 },'air');
},90000);

it('defaults Linux sudo on and remembers a withdrawal across edits at 320 px',()=>
 withVault(320,async({page,button,click,fill,lock,unlock,grants})=>{
  const secret='synthetic-linux-password';
  await page.getByRole('heading',{name:'Linux sudo · Test Linux'}).waitFor();
  expect(await page.getByRole('switch').count()).toBe(0);
  const linux=page.getByRole('article').filter({hasText:'Test Linux'});
  await linux.getByText('未设置密码').waitFor();
  expect(await linux.locator('.pk-symbol svg').count()).toBe(1);
  expect(await button('给 Agent 使用').count()).toBe(0);
  await click('更多操作');await click('设置密码');
  await fill('sudo 密码',secret);await click('取消');
  await click('设置密码');
  expect(await page.getByLabel('sudo 密码').inputValue()).toBe('');
  await fill('sudo 密码',secret);await click('加密保存');
  await button('收回').waitFor();
  await linux.getByText('密码已保存',{exact:true}).waitFor();
  expect(grants()).toMatchObject([{expiresAt:null}]);
  expect(await button('查看密码').count()).toBe(0);
  expect(await page.locator('body').innerText()).not.toContain(secret);
  expect(grants().map(g=>g.record)).toMatchObject([{kind:'sudo',account:'linux_user'}]);
  await lock();await unlock();
  await click('收回');await button('给 Agent 使用').waitFor();
  expect(grants()).toEqual([]);
  await click('更多操作');await click('更新密码');await fill('新密码','updated fixture password');await click('确认更新');
  await button('给 Agent 使用').waitFor();expect(grants()).toEqual([]);
  return {secrets:[secret,'updated fixture password'],metadata:[]};
 },undefined,'linux'),90000);

it('keeps the password list and host switch available on older hosts without Linux capabilities',()=>
 withVault(390,async({page,button})=>{
  await page.getByRole('switch').waitFor();
  expect(await button('设置密码').count()).toBe(0);
  expect(await page.getByText(/暂时无法核对/).count()).toBe(0);
 },undefined,'legacy'),90000);

it('keeps exact website account choices across alias changes and repeated unlocks',async()=>{
 await withVault(390,async({page,click,fill,lock,unlock})=>{
  const origin='https://login.example.test',username='synthetic-user',secret='fixture-web-secret';
  const open=()=>page.getByRole('button',{name:'查看账号 · '+origin}).click();
  const row=page.locator('article').filter({hasText:username});
  const control=(name:string)=>row.getByRole('button',{name,exact:true});
  const rename=async(alias:string)=>{
   await control('更多操作').click();await click('修改别名');await fill('账号别名',alias);await click('保存名称');
   await row.getByText(alias,{exact:true}).waitFor();
  };
  await click('添加账号');await fill('网站地址',origin);await click('查找网站');
  await fill('账号',username);await fill('密码',secret);await click('保存账号');
  await control('收回').waitFor();
  await rename('工作');await control('收回').click();await control('给 Agent 使用').waitFor();
  await rename('公司');await control('给 Agent 使用').waitFor();
  await lock();await unlock();await open();
  await control('给 Agent 使用').click();await control('收回').waitFor();
  await lock();await unlock();
  const directory=page.locator('article').filter({hasText:origin});
  await directory.getByRole('button',{name:'收回'}).click();
  await directory.getByRole('button',{name:'给 Agent 使用'}).waitFor();
  await open();await control('给 Agent 使用').waitFor();
  expect(await row.innerText()).not.toMatch(/截止|分钟/);
  return {secrets:[secret],metadata:[username]};
 });
},45000);

it('keeps the connected Mini vault and history independent of the viewing Mac',async()=>{
 await withVault(960,async({page,click,hostEnabled,lock,unlock,apiCalls})=>{
  const mini=page.locator('article').filter({hasText:'解锁主机 · Test Mini'});
  await mini.getByText('mini-user').waitFor();
  await mini.getByText('解锁密码已保存').waitFor();
  expect(await page.getByText(/解锁本机/).count()).toBe(0);
  expect(hostEnabled()).toBe(true);
  await mini.getByRole('switch').click();
  await expect.poll(hostEnabled).toBe(false);
  await click('使用记录');await page.getByText('主机使用记录 · Test Mini').waitFor();
  await page.getByText('SSH 调用 · 成功').waitFor();await click('返回目录');
  await lock();await unlock();await mini.getByText('未授权 Agent').waitFor();
  expect(hostEnabled()).toBe(false);expect(apiCalls).toEqual([]);
 },undefined,'remote');
},60000);

it('keeps a verified directory usable while agent status is pending and ignores late replies after lock',async()=>{
 await withVault(390,async({page,button,click,fill,lock,add,grants})=>{
  const secret='synthetic pending SSH secret';
  await add('ssh');await fill('名称','Pending SSH');await fill('主机','example.invalid');
  await fill('账号','fixture-user');await fill('密码',secret);await click('加密保存');
  await button('收回').waitFor();
  await lock();
  await page.evaluate(()=>{
   const w=window as any,bridge=w.cloustraPersonalKeyring,send=bridge.send;
   bridge.send=async(handle:string,op:any)=>{
    if(op?.action==='agent-access'&&op.input.action==='status'){
     await new Promise<void>(resolve=>{w.releaseStatus=resolve;});
     w.releaseStatus=undefined;
    }
    return send(handle,op);
   };
  });
  const start=async()=>{
   await fill('密码库口令',phrase);await click('解锁');
   await page.waitForFunction(()=>!!(window as any).releaseStatus);
   await page.getByRole('searchbox').waitFor({timeout:2000});
   await page.getByText('正在核对授权状态…').waitFor();
  };
  const finish=()=>page.evaluate(()=>(window as any).releaseStatus());
  await start();
  await fill('搜索密码串','Pending');
  expect(await button('给 Agent 使用').isDisabled()).toBe(true);
  await click('更多操作');await click('查看密码');
  await page.getByText(secret,{exact:true}).waitFor();
  await finish();
  await page.getByText('正在核对授权状态…').waitFor({state:'detached'});
  await click('隐藏并返回');
  await button('收回').waitFor();
  expect(grants()).toHaveLength(1);
  await lock();await start();await lock();await finish();
  await page.waitForFunction(()=>!(window as any).releaseStatus);
  expect(await page.getByRole('searchbox').count()).toBe(0);
  expect(await page.getByText('Pending SSH').count()).toBe(0);
  expect(grants()).toHaveLength(1);
  await fill('密码库口令',phrase);await click('解锁');
  await page.waitForFunction(()=>!!(window as any).releaseStatus);
  await finish();await button('收回').waitFor();
  return {secrets:[secret],metadata:['fixture-user','example.invalid']};
 });
},45000);

it('adds personal API credentials without opening or configuring a model',async()=>{
 await withVault(375,async({page,button,click,field,fill,lock,unlock,grants,apiCalls})=>{
  const name='Fixture API',target='https://api.example.invalid',secret='fixture-personal-api';
  expect(await button('云舱模型').count()).toBe(0);
  await click('添加账号');
  const type=field('类型');
  expect(await type.locator('option[value="api"]').count()).toBe(0);
  await type.selectOption('other-api');
  await fill('名称',name);
  await fill('服务地址或标识',target);
  await fill('API 密钥',secret);
  await click('加密保存');
  const row=page.getByRole('article').filter({hasText:target});
  await row.getByRole('heading',{name,exact:true}).waitFor();
  expect(grants()).toHaveLength(0);
  await lock();await unlock();
  await row.getByRole('heading',{name,exact:true}).waitFor();
  await field('个人记录分类').selectOption('api');
  await click('添加账号');
  expect(await type.inputValue()).toBe('other-api');
  await field('服务地址或标识').waitFor();
  expect(await page.getByRole('dialog').count()).toBe(0);
  await click('返回目录');
  expect(apiCalls).toEqual([]);
  return {secrets:[secret],metadata:[name,target]};
 });
},60000);
