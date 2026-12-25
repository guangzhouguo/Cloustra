import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,privateDecrypt,randomUUID} from 'node:crypto';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {openPersonalKeyring} from '../src/shared/personal-keyring';
import type {WebPasswordStatus} from '../src/shared/web-passwords';

it('offers local SSH only with a desktop capability and sends the chosen encrypted SSH record',async()=>{
 const root=mkdtempSync(join(tmpdir(),'local-ssh-panel-'));
 const binding={accountId:randomUUID(),brainId:randomUUID()},db=new BrainWebPasswords(root,binding.accountId,binding.brainId);
 const phrase='fixture personal phrase',secret='fixture-device-secret';
 const vault=await openPersonalKeyring(binding,db.dispatch({action:'status'}) as WebPasswordStatus,phrase,async op=>db.dispatch(op));
 await vault.addTencentSsh({username:'fixture',target:'fixture.invalid',port:22,password:secret});
 const {id,revision}=(await vault.list())[0],grantId=randomUUID();
 const grant={reference:{id,revision},grantId,expiresAt:null};
 const keys=generateKeyPairSync('rsa',{modulusLength:2048}),challengeId=randomUUID(),actions:string[]=[];
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(12000);
  await page.exposeFunction('operation',async(op:any)=>{
   expect(JSON.stringify(op)).not.toContain(secret);
   if(op.action==='agent-access')return {continuous:true,paused:false,hostEnabled:false,hostSupported:false,grants:[grant]};
   if(op.action!=='device-ssh')return db.dispatch(op);
   if(op.operation==='status')return [];
   if(op.operation==='usage')return null;
   actions.push(op.operation);
   expect(op.target).toEqual({reference:grant.reference,grantId});
   if(op.operation==='begin'){
    expect(op.metadata.kind).toBe('ssh');
    return {id:challengeId,expiresAt:Date.now()+60000,publicKey:keys.publicKey.export({type:'spki',format:'pem'})};
   }
   if(op.operation==='remove')return [];
   expect(op.challengeId).toBe(challengeId);
   expect(privateDecrypt({key:keys.privateKey,oaepHash:'sha256'},Buffer.from(op.ciphertext,'base64')).toString()).toBe(secret);
   return [grantId];
  });
  await page.addInitScript(binding=>{
   const w=window as any;
   w.cloustraPersonalKeyring={connect:async()=>({binding,owner:'fixture',handle:'fixture',...(new URLSearchParams(location.search).get('case')==='1'?{deviceSsh:true}:{})}),
    send:async(_:string,op:unknown)=>op===null?true:w.operation(op)};
  },binding);
  for(const capable of [true,false]){
   await page.goto('http://127.0.0.1:'+(server.httpServer!.address() as any).port+'/tests/fixtures/credential-vault.html?local=1&checkLanguage&case='+Number(capable),{timeout:45000});
   await page.getByRole('heading',{name:'个人密码串',exact:true}).waitFor();
   await page.getByLabel('密码库口令',{exact:true}).fill(phrase);
   await page.getByRole('button',{name:'解锁',exact:true}).click();
   const row=page.locator('article').filter({hasText:'fixture.invalid'});
   await row.getByRole('heading',{name:'腾讯云 SSH'}).waitFor();
   await row.getByRole('button',{name:'收回',exact:true}).waitFor();
   await row.getByRole('button',{name:'更多操作'}).click();
   const enable=row.getByRole('button',{name:/允许本机代用 SSH/});
   if(!capable){expect(await enable.count()).toBe(0);continue;}
   await enable.click();
   await row.getByRole('button',{name:'停止本机 SSH 代用'}).waitFor();
   await page.getByLabel('界面语言').selectOption('en');
   await page.getByRole('heading',{name:'Personal keychain',exact:true}).waitFor();
   await row.getByRole('heading',{name:'Tencent Cloud SSH'}).waitFor();
   await row.getByText('SSH allowed on this device for this session').waitFor();
   await page.getByText('The agent on this device can use SSH until you sign out or quit Cloustra.').waitFor();
   const stop=row.getByRole('button',{name:'Stop SSH access on this device'});
   await stop.click();
   const allow=row.getByRole('button',{name:'Allow SSH on this device for this session'});
   await allow.waitFor();
   expect(await allow.evaluate(b=>b.scrollWidth<=b.clientWidth+1&&b.getBoundingClientRect().right<=innerWidth)).toBe(true);
   await page.setViewportSize({width:1280,height:860});
   await allow.click({trial:true});
   await page.getByLabel('Language').selectOption('zh-CN');
   await enable.waitFor();
   await page.getByText('已停止本机 SSH 代用。').waitFor();
   await page.getByRole('button',{name:'使用记录',exact:true}).click();
   await page.getByText('无法读取本机 SSH 使用记录。').waitFor();
   await page.getByLabel('界面语言').selectOption('en');
   await page.getByText('SSH usage on this device',{exact:true}).waitFor();
   await page.getByText('Couldn’t load SSH usage on this device.').waitFor();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  }
  expect(actions).toEqual(['begin','save','remove']);
 }finally{await browser.close();await server.close();db.close();rmSync(root,{recursive:true,force:true});}
},100000);
