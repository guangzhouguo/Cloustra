import {it,expect} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords.js';
import {openPersonalKeyring} from '../src/shared/personal-keyring.js';
import type {WebPasswordStatus} from '../src/shared/web-passwords.js';
import {fixtureKeys,fixtureKeeper,openTestModel} from './model-service-fixture.js';

it('edits, filters, assigns, pauses and removes local model accounts without ever rendering their keys',async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'model-manager-ui-'));
 const [accountId,brainId]=JSON.parse(fixtureKeeper);
 const binding={accountId,brainId};
 const brain=new BrainWebPasswords(dataDir,binding.accountId,binding.brainId);
 const phrase='fixture-keyring-passphrase';
 const ring=await openPersonalKeyring(binding,brain.dispatch({action:'status'}) as WebPasswordStatus,phrase,async op=>brain.dispatch(op));
 await ring.save({kind:'api',name:'个人试用',target:'https://api.deepseek.com',username:'owner',password:'fixture-picked-key'});
 await ring.save({kind:'api',name:'无关账号',target:'https://api.deepseek.com.invalid',username:'other',password:'fixture-unrelated-key'});
 const models=await openTestModel({dataDir,legacyModel:'deepseek-flash',readLegacyKey:async()=>'fixture-personal',keyStore:fixtureKeys()});
 models.configureWorkspace({
  targets:()=>({projects:[{id:'project',name:'研究课题'}],sessions:[{id:'session',projectId:'project',name:'论文'}]}),
  session:threadId=>threadId==='thread'?{id:'session',projectId:'project'}:null,
 });
 const vite=await createServer({server:{host:'127.0.0.1',port:0,watch:null},logLevel:'silent'});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  await vite.listen();
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(8000);
  const operations:string[]=[];
  await page.exposeFunction('keyringFixture',(op:{action:string})=>{
    operations.push(op.action);
    if(!['status','list','put','remove'].includes(op.action))throw Error('Unexpected operation');
    return brain.dispatch(op);
  });
  await page.addInitScript(binding=>{
   (window as any).cloustraPersonalKeyring={connect:async()=>({binding,handle:'test',owner:'owner'}),
     send:async(_:string,op:unknown)=>op===null?true:(window as any).keyringFixture(op)};
  },binding);
  const probes:string[]=[];let keeper=true,reads=0;
  await page.route('**/api/**',async route=>{
   const request=route.request(),path=new URL(request.url()).pathname;
   try{
    if(path==='/api/host/capabilities')return route.fulfill({json:{platform:'linux',features:[],readiness:{steps:[]}}});
    if(!keeper&&path.startsWith('/api/model-service/'))return route.fulfill({status:403,json:{error:'请在账号主机管理密钥。'}});
    if(path==='/api/model-service/keeper'){
     await models.confirmKeeper(request.postDataJSON().generation);
     return route.fulfill({json:{verified:true}});
    }
    if(path==='/api/model-service/connections'){
     if(request.method()==='GET')reads++;
     const json=request.method()==='GET'?models.catalog():await models.change(request.postDataJSON());
     return route.fulfill({json});
    }
    if(path==='/api/model-service/targets')return route.fulfill({json:models.targets()});
    if(path==='/api/model-service/test'){
     probes.push(request.postDataJSON().baseUrl);
     return route.fulfill({json:{ok:true,message:'已验证测试模型'}});
    }
    return route.fulfill({status:404,json:{error:'Unexpected fixture request'}});
   }catch{return route.fulfill({status:409,json:{error:'测试配置受限'}});}
  });
  const address=vite.httpServer!.address() as {port:number};
  const url='http://127.0.0.1:'+address.port+'/tests/fixtures/model-service.html';
  const unlock=async()=>{
   await page.locator('input[name=phrase]').fill(phrase);
   await page.getByRole('button',{name:'解锁',exact:true}).click();
  };
  await page.goto(url);await unlock();
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('新增连接').click();
  expect(new Set(operations)).toEqual(new Set(['status','list']));
  expect(await page.getByLabel('密码库口令',{exact:true}).count()).toBe(0);
  await page.getByLabel('连接名称').fill('研究连接');
  const openPicker=async()=>{
   await button('从个人密码串选择').click();
   await page.getByLabel('密码库口令',{exact:true}).fill(phrase);
   await button('解锁').click();
   await button('选用 个人试用').waitFor();
   expect(await page.getByRole('dialog').getByText('无关账号').count()).toBe(0);
  };
  await openPicker();
  await button('锁定').click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  expect(await page.getByLabel('连接名称').inputValue()).toBe('研究连接');
  expect(await button('测试连接').isDisabled()).toBe(true);
  await openPicker();
  await button('选用 个人试用').click();
  await page.getByLabel('再次输入密码库口令',{exact:true}).fill(phrase);
  await button('确认选用').click();
  await button('清除选择').waitFor();
  expect(probes).toEqual([]);
  expect(await page.locator('body').innerHTML()).not.toContain('fixture-picked-key');
  expect(await button('测试连接').isEnabled()).toBe(true);
  const current=(await ring.list()).find(r=>r.name==='个人试用')!;
  await ring.rename(current,'个人试用新版');
  await button('测试连接').click();
  await page.getByText('账号、密钥或连接已变化，请重新选择。').waitFor();
  expect(probes).toEqual([]);
  expect(await button('测试连接').isDisabled()).toBe(true);
  await page.getByLabel('API key',{exact:true}).fill('fixture-previous');
  await page.getByLabel('Anthropic 兼容 API 地址').fill('https://fixture.example/anthropic');
  expect(await page.getByLabel('API key',{exact:true}).inputValue()).toBe('');
  expect(await button('测试连接').isDisabled()).toBe(true);
  await page.getByLabel('API key',{exact:true}).fill('fixture-research');
  await page.getByLabel('默认模型 ID').fill('research-model');
  await page.getByLabel('每月任务提醒',{exact:false}).fill('3');
  await button('测试连接').click();
  await page.getByText('已验证测试模型').waitFor();
  expect(probes).toEqual(['https://fixture.example/anthropic']);
  await button('保存设置').click();
  const row=page.locator('.model-account').filter({hasText:'研究连接'});
  await row.waitFor();
  expect(await page.locator('input[type=password]').count()).toBe(0);
  // Exercise the panel's search prop independently of the keychain UI.
  await page.goto(url+'?search=research-model');await unlock();
  await row.waitFor();
  expect(await page.locator('.model-account').count()).toBe(1);
  await page.goto(url);await unlock();
  await row.waitFor();
  expect(await page.locator('.model-account').count()).toBe(2);
  await button('项目与会话绑定').click();
  await page.getByLabel('项目',{exact:true}).selectOption('project');
  await page.getByLabel('使用连接',{exact:true}).selectOption({label:'研究连接 · research-model'});
  await button('指定项目默认').click();
  await page.getByText('项目 · 研究课题 → 研究连接').waitFor();
  expect(models.defaultModel('thread')).toBe('research-model');
  expect(models.defaultModel()).toBe('deepseek-flash');
  await row.getByRole('button',{name:'停用'}).click();
  await row.getByRole('button',{name:'启用'}).waitFor();
  expect(models.configured('thread')).toBe(false);
  expect(models.configured()).toBe(true);
  await row.getByRole('button',{name:'启用'}).click();
  await button('取消指定').click();
  await row.getByRole('button',{name:'删除'}).click();
  await button('确认删除').click();
  await row.waitFor({state:'detached'});
  expect(models.catalog().connections).toHaveLength(1);
  // The quick switch and backup editor exercise the same keeper and catalog as the full manager.
  const previousReads=reads;
  await page.goto(url+'?feature=managed');
  await button('查看本机可用功能').click();
  await page.locator('.host-capabilities-dialog').waitFor();
  expect(await page.locator('.host-capabilities-dialog').innerText()).not.toContain('云舱模型');
  expect(await button('连接设置').count()).toBe(0);
  expect(reads).toBe(previousReads);
  await page.goto(url+'?feature=local');
  await button('查看本机可用功能').click();
  expect(await page.locator('.host-capabilities-dialog input').count()).toBe(0);
  await button('关闭功能状态').click();
  await button('云舱模型').click();await unlock();
  const pickModel=page.getByRole('combobox',{name:'默认模型',exact:true});
  await pickModel.selectOption('deepseek-v4-pro');
  await button('保存更改').click();
  await expect.poll(()=>models.defaultModel()).toBe('deepseek-v4-pro');
  await button('连接设置').click();
  await button('新增连接').click();
  await page.getByLabel('连接名称',{exact:true}).fill('备用');
  await page.getByRole('combobox',{name:'模型名称',exact:true}).selectOption('');
  await page.getByLabel('模型 ID',{exact:true}).fill('private-model');
  await page.getByLabel('API key',{exact:true}).fill('fixture-backup');
  await button('保存连接').click();
  await button('设为个人默认').waitFor();
  expect(models.defaultModel()).toBe('deepseek-v4-pro');
  expect(await page.getByLabel('连接名称',{exact:true}).inputValue()).toBe('备用');
  expect(await page.locator('body').innerHTML()).not.toContain('fixture-backup');
  await button('设为个人默认').click();
  await expect.poll(()=>models.defaultModel()).toBe('private-model');
  await page.getByText('更多设置',{exact:true}).click();
  await button('管理连接与项目绑定').click();
  await button('项目与会话绑定').waitFor();
  expect(probes).toHaveLength(1);
  await page.goto(url);await unlock();
  await button('新增连接').click();
  await page.getByLabel('API key',{exact:true}).fill('fixture-revoked');
  keeper=false;
  await button('测试连接').click();
  await page.getByText(/未提交密钥/).waitFor();
  expect(probes).toHaveLength(1);
  expect(await page.locator('input[type=password]').count()).toBe(0);
  await page.getByRole('region',{name:'主机模型连接'}).getByRole('button',{name:'刷新',exact:true}).click();
  await page.getByText('请在账号主机管理密钥。').waitFor();
  expect(await button('新增连接').count()).toBe(0);
  expect(await page.locator('.model-account').count()).toBe(0);
  expect(new Set(operations)).toEqual(new Set(['status','list','put','remove']));
  const browserState=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.body.innerText]));
  expect(browserState).not.toMatch(/fixture-(research|picked|unrelated|personal|revoked)/);
  expect(await page.evaluate(()=>document.body.scrollWidth<=window.innerWidth)).toBe(true);
 }finally{
  await browser.close();await vite.close();brain.close();models.close();await rm(dataDir,{recursive:true,force:true});
 }
},40000);
