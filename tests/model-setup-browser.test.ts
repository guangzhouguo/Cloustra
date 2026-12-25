import {it,expect} from 'vitest';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {openPersonalKeyring} from '../src/shared/personal-keyring';
import type {WebPasswordStatus} from '../src/shared/web-passwords';
import {modelSetupOperation,openModelEdit,openModelSetup} from '../src/shared/model-setup.js';
import {openModelCommand} from '../src/shared/model-management.js';
import {createFormOffer} from '../src/shared/website-fill.js';
import {fixtureKeeper,openTestModel} from './model-service-fixture.js';

it('keeps model setup separate from feature status in both languages, saves a default from the vault and only sends sealed setup data from a second device',async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'model-setup-ui-'));
 const [accountId,brainId]=JSON.parse(fixtureKeeper),binding={accountId,brainId};
 const db=new BrainWebPasswords(dataDir,accountId,brainId);
 const phrase='fixture model keychain password';
 const models=await openTestModel({dataDir,legacyModel:'deepseek-flash'});
 const vite=await createServer({server:{host:'127.0.0.1',port:0,watch:null},logLevel:'silent'});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  await vite.listen();
  const url='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/model-service.html';
  const page=await browser.newPage({viewport:{width:375,height:790}});
  page.setDefaultTimeout(7500);
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const unlock=async()=>{
   expect(await page.getByLabel('API key',{exact:true}).count()).toBe(0);
   const field=page.locator('input[name=phrase]');
   await field.fill(phrase);
   if(await page.locator('input[name=again]').count())await page.locator('input[name=again]').fill(phrase);
   await field.press('Enter');
  };
  const testKey='fixture-first-input',secondKey='fixture-remote-input';
  let local=true,reads=0,saves=0,probes=0,offline=false,loseReply=false;
  let locked=true,retries=0,refreshes=0;
  const challenge=await createFormOffer();
  const rotation=await createFormOffer();
  const edit={offer:rotation.offer,model:'deepseek-flash',baseUrl:'https://api.deepseek.com/anthropic',
   activeId:models.catalog().activeId,generation:crypto.randomUUID()};
  const ipc:unknown[]=[];
  let fullCatalog=false,allowEdit=false;
  let opened='';
  await page.exposeFunction('fixtureSend',async(raw:unknown)=>{
   const op=modelSetupOperation.safeParse(raw);
   if(!op.success)return db.dispatch(raw);
   ipc.push(raw);
   if(offline)throw Error('fixture connection failed');
   if(fullCatalog){
    const management={offer:challenge.offer,generation:models.catalog().generation};
    const {input}=op.data;
    if(!input)return {configured:true,management};
    if(!('intent' in input)||input.intent!=='manage')throw Error('Expected catalog read');
    const {owner,...sealed}=input;
    expect(owner.signature).toBeTruthy();
    expect(await openModelCommand(challenge.privateKey,binding,management,sealed)).toEqual({kind:'catalog'});
    return {configured:true,managed:{kind:'catalog',catalog:models.catalog()}};
   }
   if(!op.data.input)return opened?{configured:true,...(allowEdit?{edit}:{})}:{configured:false,activeId:edit.activeId,offer:challenge.offer};
   if('intent' in op.data.input){
    if(!allowEdit||op.data.input.intent!=='edit')throw Error('Unexpected edit');
    const {owner,...sealed}=op.data.input;
    expect(owner.signature).toBeTruthy();
    opened=(await openModelEdit(rotation.privateKey,binding,edit,sealed)).apiKey;
    return {configured:true};
   }
   expect(op.data.input.model).toBe(loseReply?'deepseek-v4-pro':'deepseek-flash');
   opened=await openModelSetup(challenge.privateKey,binding,op.data.input);
   if(loseReply)throw Error('fixture lost receipt');
   return {configured:true};
  });
  await page.addInitScript(binding=>{
   (window as any).cloustraPersonalKeyring={connect:async()=>({binding,handle:'fixture',owner:'fixture',devices:{brain:'Mini'}}),
    send:async(_handle:string,raw:unknown)=>raw===null?true:(window as any).fixtureSend(raw)};
  },binding);
  await page.route('**/api/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   if(path==='/api/host/capabilities')return route.fulfill({json:{platform:'linux',features:[],readiness:{steps:[]}}});
   if(path.endsWith('/test'))probes++;
   if(path==='/api/model-service'){
    refreshes++;return route.fulfill({json:models.publicSettings(false)});
   }
   if(path==='/api/model-service/retry'){
    retries++;
    expect(req.postDataJSON()).toEqual({});
    if(locked)return route.fulfill({status:503,json:{error:'test storage locked'}});
    return route.fulfill({json:models.catalog()});
   }
   if(path==='/api/model-service/connections'){
    if(req.method()==='GET')reads++;else saves++;
    if(locked)return route.fulfill({status:503,json:{error:'test storage locked'}});
    if(!local)return route.fulfill({status:403,json:{error:'host only'}});
    return route.fulfill({json:req.method()==='GET'?models.catalog():await models.change(req.postDataJSON())});
   }
   if(path==='/api/model-service/keeper'){
    await models.confirmKeeper(req.postDataJSON().generation);
    return route.fulfill({json:{verified:true}});
   }
   return route.fulfill({status:404,json:{}});
  });
  for(const width of [1280,375])for(const english of [false,true]){
   await page.setViewportSize({width,height:790});
   await page.goto(url+'?feature=required'+(english?'&en':''));
   await page.locator('.host-capabilities-entry').click();
   const status=page.locator('.host-capabilities-dialog');
   await status.waitFor();
   expect(await status.innerText()).not.toMatch(/云舱模型|配置模型|Cloustra model|Configure model|DeepSeek Harness/);
   expect(await status.locator('[data-setup-step="model"],input,select').count()).toBe(0);
   expect(await status.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   expect(reads).toBe(0);
   await page.keyboard.press('Escape');
   await button(english?'Cloustra model':'云舱模型').waitFor();
  }
  await page.goto(url+'?feature=required');
  await button('云舱模型').click();
  await unlock();
  const key=page.getByLabel('API key',{exact:true});
  await key.fill(testKey);
  expect(await key.getAttribute('type')).toBe('password');
  const dialog=page.locator('.vault-model-dialog');
  const defaultFields=async()=>{
   expect(await dialog.locator('input,select,textarea').count()).toBe(4);
   const fields=dialog.locator('.feature-field > span');
   const english=(await dialog.innerText()).includes('Save and enable');
   expect(await fields.allTextContents()).toEqual(['Base URL',english?'API format':'API 格式','API Key',english?'Model name':'模型名称']);
   expect(await dialog.getByLabel('Base URL').inputValue()).toBe('https://api.deepseek.com/anthropic');
   const format=dialog.getByLabel(english?'API format':'API 格式');
   expect(await format.inputValue()).toBe('Anthropic Messages');
   expect(await format.isEditable()).toBe(false);
   expect(await dialog.getByLabel(english?'Model name':'模型名称').inputValue()).toBe('deepseek-flash');
   expect(await key.getAttribute('type')).toBe('password');
   expect(await dialog.innerText()).toContain('DeepSeek Harness');
   expect(await dialog.innerText()).toContain('deepseek-flash');
   expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  };
  await defaultFields();
  await button('保存并启用').click();
  await dialog.getByRole('alert').filter({hasText:'密钥未发送'}).waitFor();
  expect(await key.inputValue()).toBe(testKey);
  expect(saves).toBe(0);
  locked=false;
  await button('保存并启用').click();
  await button('连接设置').waitFor();
  expect(retries).toBeGreaterThan(0);
  expect(models.configured()).toBe(true);
  const snapshot=await models.authorizedSnapshot();
  expect(snapshot.apiKey).toBe(testKey);
  expect(snapshot.model).toBe('deepseek-flash');
  expect(snapshot.baseUrl).toBe('https://api.deepseek.com/anthropic');
  expect(ipc).toEqual([]);
  const checkVault=async(expected:string)=>{
   const vault=await openPersonalKeyring(binding,db.dispatch({action:'status'}) as WebPasswordStatus,phrase,async op=>db.dispatch(op));
   expect(await vault.list()).toEqual([]);
   const rows=await vault.models.list();
   expect(rows).toHaveLength(1);
   expect(JSON.stringify(rows)).not.toContain(expected);
   expect(await vault.models.read(rows[0])).toMatchObject({apiKey:expected});
  };
  await checkVault(testKey);
  const localRefreshes=refreshes;
  local=false;offline=true;
  await page.goto(url+'?feature=required');
  await button('云舱模型').click();
  await unlock();
  await key.fill(secondKey);
  await defaultFields();
  expect(await dialog.getByRole('alert').count()).toBe(0);
  await key.press('Enter');
  await dialog.getByRole('alert').filter({hasText:'密钥未发送'}).waitFor();
  expect(await key.inputValue()).toBe(secondKey);
  expect(opened).toBe('');
  await page.keyboard.press('Escape');
  await button('继续编辑').click();
  offline=false;
  await button('保存并启用').click();
  await button('完成').waitFor();
  expect(opened).toBe(secondKey);
  await expect.poll(()=>refreshes).toBe(localRefreshes+1);
  expect(JSON.stringify(ipc)).not.toContain(secondKey);
  const writes=()=>ipc.filter(raw=>{
   const {input}=modelSetupOperation.parse(raw);
   return input&&(!('intent' in input)||input.intent!=='manage');
  });
  expect(writes()).toHaveLength(1);
  expect(await page.locator('.vault-model-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await button('完成').click();
  await button('云舱模型').click();
  await unlock();
  await button('完成').waitFor();
  expect(await key.count()).toBe(0);
  expect(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.body.innerHTML]))).not.toContain(secondKey);
  await checkVault(secondKey);
  await button('完成').click();
  allowEdit=true;
  await button('云舱模型').click();
  await page.locator('input[name=phrase]').fill('wrong fixture password');
  await page.locator('input[name=phrase]').press('Enter');
  await dialog.getByRole('alert').waitFor();
  expect(await key.count()).toBe(0);
  await unlock();
  await dialog.getByText('已配置此连接。输入新的 API 密钥可替换原密钥。').waitFor();
  expect(await key.inputValue()).toBe('');
  expect(await dialog.getByLabel('Base URL').isEditable()).toBe(false);
  const rotated='fixture-rotated-key';
  await key.fill(rotated);await button('保存并启用').click();
  await button('完成').waitFor();
  expect(opened).toBe(rotated);
  expect(JSON.stringify(ipc)).not.toContain(rotated);
  await checkVault(rotated);
  allowEdit=false;
  // A non-keeper can have a stale configured status in the local workspace.
  // Its 403 must switch to a fresh account panel rather than loop on setup.
  fullCatalog=true;
  await page.goto(url+'?feature=brain');
  await button('云舱模型').click();await unlock();
  await button('连接设置').click();
  expect(await dialog.getByLabel('Base URL').isEditable()).toBe(true);
  fullCatalog=false;
  // The isolated desktop overlay has no local settings and must never use the viewer's service.
  const before={reads,refreshes};
  opened='';offline=true;
  await page.addInitScript(()=>{(window as any).cloustraKeyringOverlay=true});
  await page.setViewportSize({width:1240,height:840});
  await page.goto(url+'?feature=required&en');
  await button('Cloustra model').click();await unlock();
  await key.fill(secondKey);
  await defaultFields();
  expect(await dialog.getByLabel('Base URL').isEditable()).toBe(false);
  await dialog.getByLabel('Model name').selectOption('deepseek-v4-pro');
  await button('Save and enable').click();
  await dialog.getByRole('alert').filter({hasText:'key was not sent'}).waitFor();
  expect(await dialog.innerText()).not.toMatch(/[一-龥]/);
  expect(await key.inputValue()).toBe(secondKey);
  offline=false;loseReply=true;
  await button('Save and enable').click();
  await button('Check save status').waitFor();
  expect(await key.count()).toBe(0);
  expect(writes()).toHaveLength(3);
  await button('Check save status').click();
  await button('Done').waitFor();
  expect(await dialog.innerText()).toContain('keychain sync could not be confirmed');
  expect(writes()).toHaveLength(3);
  expect({reads,refreshes}).toEqual(before);
  expect(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.body.innerHTML]))).not.toContain(secondKey);
  expect({probes,saves}).toEqual({probes:0,saves:1});
 }finally{
  await browser.close();await vite.close();db.close();models.close();await rm(dataDir,{recursive:true,force:true});
 }
},75000);

it('opens the actual desktop overlay in the workspace language and keeps model drafts bound to the selected host',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'model-overlay-ui-'));
 const [accountId,brainId]=JSON.parse(fixtureKeeper);
 const db=new BrainWebPasswords(dir,accountId,brainId);
 const models=await openTestModel({dataDir:dir,legacyModel:'deepseek-flash'});
 const vite=await createServer({server:{host:'127.0.0.1',port:0,watch:null,hmr:false},logLevel:'silent'});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  await vite.listen();
  const url='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/?keyringOverlay=1';
  let resolve!:()=>void;
  const stalled=new Promise<void>(done=>{resolve=done});
  let attempts=0,posts=0;
  const challenge=await createFormOffer();
  const commands:unknown[]=[];
  let connected=false,conflict=true,hold=false,paused=false;
  let resume!:()=>void;
  const pending=new Promise<void>(done=>{resume=done;});
  const offer=()=>({offer:challenge.offer,generation:models.catalog().generation});
  const localRequests:string[]=[];
  const open=async(mode:'credentials'|'model')=>{
   const page=await browser.newPage({viewport:{width:1180,height:820}});
   page.setDefaultTimeout(14000);
   await page.exposeFunction('operation',async(raw:unknown)=>{
    const op=modelSetupOperation.safeParse(raw);
    if(!op.success)return db.dispatch(raw);
    if(connected){
     if(conflict){conflict=false;throw Error('MODEL_SETUP_EXISTS');}
     const {input}=op.data;
     if(!input){
      if(hold){paused=true;await pending;}
      return {configured:true,management:offer()};
     }
     if(!('intent' in input)||input.intent!=='manage')throw Error('Unexpected fallback');
     commands.push(raw);
     const {owner,...sealed}=input;
     expect(owner.signature).toBeTruthy();
     const cmd=await openModelCommand(challenge.privateKey,{accountId,brainId},offer(),sealed);
     if(cmd.kind==='catalog')return {configured:true,managed:{kind:'catalog',catalog:models.catalog()}};
     if(cmd.kind==='change')return {configured:true,managed:{kind:'catalog',changed:true,catalog:await models.change(cmd.change)}};
     throw Error('Unexpected command');
    }
    if(op.data.input){posts++;return {configured:true};}
    attempts++;
    if(attempts===1)throw Error('offline');
    await stalled;
    throw Error('unreachable');
   });
   await page.addInitScript(({accountId,brainId,mode})=>{
    const w=window as any;
    let changeLanguage:(value:string)=>void;
    let currentHost=brainId;
    // The loopback workspace has the opposite language to the Air desktop.
    localStorage.setItem('cloustra:language',mode==='credentials'?'zh-CN':'en');
    w.cloustraKeyringOverlay={
     mode,language:mode==='credentials'?'en':'zh-CN',
     onLanguage:(listener:typeof changeLanguage)=>{changeLanguage=listener;return ()=>{};},
     close:async()=>{document.body.dataset.closed='yes';return true;},
    };
    w.setDesktopLanguage=(language:string)=>changeLanguage(language);
    w.cloustraPersonalKeyring={
     connect:async()=>({binding:{accountId,brainId:currentHost},handle:currentHost,owner:'fixture',
      devices:{brain:'Mini',selected:'Mini',remote:true,selectedBrain:true}}),
     send:async(handle:string,op:unknown)=>{
      if(handle!==currentHost)throw Error('Account host changed');
      return op===null?true:w.operation(op);
     },
    };
    w.changeKeeper=()=>{currentHost=crypto.randomUUID();};
   },{accountId,brainId,mode});
   await page.route('**/api/**',route=>{
    localRequests.push(new URL(route.request().url()).pathname);
    return route.abort();
   });
   await page.goto(url);
   return page;
  };

  const credentials=await open('credentials');
  const accounts=credentials.getByRole('dialog',{name:'Accounts and keys',exact:true});
  await accounts.getByLabel('Keychain password',{exact:true}).waitFor();
  expect(await accounts.innerText()).not.toMatch(/\p{Script=Han}/u);
  expect(await accounts.innerText()).not.toMatch(/Cloustra model|Configure model|DeepSeek Harness/);
  const close=accounts.getByRole('button',{name:'Close Accounts and keys',exact:true});
  expect(await close.locator('svg').isVisible()).toBe(true);
  expect(await close.evaluate(el=>el===document.activeElement||el.matches(':focus-visible'))).toBe(false);
  await credentials.keyboard.press('Tab');
  expect(await close.evaluate(el=>el===document.activeElement&&el.matches(':focus-visible')&&
   getComputedStyle(el).outlineStyle!=='none'&&parseFloat(getComputedStyle(el).outlineWidth)>0)).toBe(true);
  await credentials.evaluate(()=>(window as any).setDesktopLanguage('zh-CN'));
  const translated=credentials.getByRole('dialog',{name:'账号与密钥',exact:true});
  await translated.getByLabel('密码库口令',{exact:true}).waitFor();
  expect(await translated.innerText()).not.toMatch(/云舱模型|配置模型|DeepSeek Harness/);
  await translated.getByRole('button',{name:'关闭账号与密钥'}).click();
  await credentials.locator('body[data-closed=yes]').waitFor({state:'attached'});
  await credentials.close();
  expect(attempts).toBe(0);

  const page=await open('model');
  const dialog=page.locator('.vault-model-dialog'),key=dialog.getByLabel('API key',{exact:true});
  const phrase='fixture model overlay';
  await dialog.getByLabel('密码库口令',{exact:true}).fill(phrase);
  await dialog.getByLabel('确认口令',{exact:true}).fill(phrase);
  expect(await page.locator('dialog').count()).toBe(1);
  expect(await page.locator('.credential-vault').count()).toBe(0);
  expect(attempts).toBe(0);
  await dialog.getByRole('button',{name:'创建并解锁'}).click();
  await key.fill('fixture-draft');
  await expect.poll(()=>attempts).toBeGreaterThan(0);
  expect(await dialog.locator('input,select,textarea').count()).toBe(4);
  expect(await dialog.getByRole('alert').count()).toBe(0);
  await page.evaluate(()=>(window as any).setDesktopLanguage('en'));
  await dialog.getByRole('button',{name:'Save and enable'}).waitFor();
  expect(await key.inputValue()).toBe('fixture-draft');
  expect(await dialog.innerText()).toContain('The default model is deepseek-flash.');
  expect(await dialog.innerText()).not.toMatch(/\p{Script=Han}/u);
  await page.setViewportSize({width:375,height:770});
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await key.press('Enter');
  resolve();
  await dialog.getByRole('alert').filter({hasText:'key was not sent'}).waitFor();
  expect(await key.inputValue()).toBe('fixture-draft');
  await page.evaluate(()=>(window as any).changeKeeper());
  await dialog.getByRole('button',{name:'Save and enable'}).click();
  await dialog.getByRole('alert').filter({hasText:'settings changed'}).waitFor();
  expect(await key.count()).toBe(0);
  expect(posts).toBe(0);
  await page.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:account-change'})));
  await page.locator('body[data-closed=yes]').waitFor({state:'attached'});
  await page.close();

  // Reopen on the Air while connected to Mini. A conflict must be
  // recoverable without showing a second dialog or moving to the Air.
  connected=true;
  const client=await open('model');
  await client.getByLabel('密码库口令',{exact:true}).waitFor();
  await client.evaluate(()=>(window as any).setDesktopLanguage('en'));
  const modal=client.locator('.vault-model-dialog');
  const button=(name:string)=>modal.getByRole('button',{name,exact:true});
  const password=modal.getByLabel('Keychain password',{exact:true});
  await password.fill(phrase);await password.press('Enter');
  await button('Retry').click();
  await modal.getByLabel('API key',{exact:true}).fill('fixture-first-secret');
  await button('Save and enable').click();
  await button('Connection settings').click();
  expect(await modal.getByLabel('Base URL').isEditable()).toBe(true);
  await modal.getByLabel('Base URL').fill('https://example.org/anthropic');
  await modal.getByLabel('API key',{exact:true}).fill('fixture-rotated-secret');
  await button('Save changes').click();
  await button('Connection settings').click();
  expect(await modal.getByLabel('Base URL').inputValue()).toBe('https://example.org/anthropic');
  await button('Add connection').click();
  await modal.getByLabel('Connection name',{exact:true}).fill('Backup');
  await modal.getByLabel('API key',{exact:true}).fill('fixture-second-secret');
  await button('Save connection').click();
  await button('Set as default').click();
  await expect.poll(()=>models.catalog().connections.find(c=>c.id===models.catalog().activeId)?.name).toBe('Backup');
  await client.setViewportSize({width:375,height:770});
  expect(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(await client.locator('dialog').count()).toBe(1);
  expect(await modal.innerText()).not.toMatch(/\p{Script=Han}/u);
  expect(JSON.stringify(commands)).not.toMatch(/fixture-.*secret|Backup/);
  await modal.getByText('More settings',{exact:true}).click();
  await button('Manage connections and assignments').click();
  const old=modal.locator('.model-account').filter({hasText:'Personal model'});
  await old.getByRole('button',{name:'Delete',exact:true}).click();
  await button('Confirm deletion').click();
  await old.waitFor({state:'detached'});
  expect(models.catalog().connections).toHaveLength(1);
  expect(commands).toHaveLength(6);
  // An in-flight operation cannot survive a vault lock before submission.
  hold=true;
  await button('Disable').click();
  await expect.poll(()=>paused).toBe(true);
  await button('Back to Cloustra model').click();
  await client.keyboard.press('Escape');
  expect(await button('Disable').isVisible()).toBe(true);
  await client.evaluate(()=>window.dispatchEvent(new CustomEvent('cloustra:keyring-lock')));
  await client.locator('body[data-closed=yes]').waitFor({state:'attached'});
  resume();
  await client.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  expect(commands).toHaveLength(6);
  expect(localRequests).toEqual([]);
 }finally{await browser.close();await vite.close();db.close();models.close();await rm(dir,{recursive:true,force:true});}
},60000);
