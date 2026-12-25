import {it,expect,vi} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {controlHttpFixture,jsonRequest} from './helpers/credential-control-fixture';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {openPersonalKeyring} from '../src/shared/personal-keyring';
import type {WebPasswordStatus} from '../src/shared/web-passwords';

import {executePersonal} from '../src/server/credential-vault/personal-executor';
vi.mock('../src/server/model-service-storage',async importOriginal=>({
  ...await importOriginal<typeof import('../src/server/model-service-storage')>(),
  systemKeys:()=>{
    let key:string|null=null;
    return {create:async(value:string)=>{key=value;return 'fake';},read:async()=>key,remove:async()=>{key=null;}};
  },
}));
vi.mock('../src/server/credential-vault/personal-executor',()=>({executePersonal:vi.fn(async()=>({ok:true,exitCode:0,stdout:'fixture result',stderr:'',truncated:false,uncertain:false}))}));

it.each(['Sample SSH','腾讯云 SSH'])('uses and revokes only the selected %s from an unlocked phone without terminal setup or plaintext transport',async entry=>{
  vi.mocked(executePersonal).mockClear();
  const f=await controlHttpFixture(),binding=f.binding;
  const db=new BrainWebPasswords(f.root,binding.accountId,binding.brainId);
  const key='fixture-keyring-master',secret='personal-fixture-value';
  const vault=await openPersonalKeyring(binding,db.dispatch({action:'status'}) as WebPasswordStatus,key,async op=>db.dispatch(op));
  const login={target:'fixture.invalid',port:22,username:'fixture',password:secret};
  if(entry==='腾讯云 SSH')await vault.addTencentSsh(login);
  else await vault.save({kind:'ssh',name:'Sample SSH',...login});
  const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}}),wire:string[]=[];
    page.setDefaultTimeout(8000);
    await page.route('**/api/**',async route=>{
      const req=route.request(),url=new URL(req.url());
      wire.push(req.postData()??'');
      const result=await jsonRequest(f.localBase+url.pathname+url.search,req.method(),f.localHeaders,req.postData()?req.postDataJSON():undefined);
      await route.fulfill({status:result.status,json:result.value});
    });
    await page.exposeFunction('fixtureCryptogram',(op:any)=>{
      wire.push(JSON.stringify(op));
      if(op.action==='agent-access')return f.vault.agentAccess(binding,f.session.id,op.input,()=>{});
      return db.dispatch(op);
    });
    await page.addInitScript(binding=>{
      (window as any).cloustraPersonalKeyring={
        connect:async()=>({binding,owner:'fixture',handle:'fixture'}),
        send:async(_:string,op:unknown)=>op===null?true:(window as any).fixtureCryptogram(op),
      };
    },binding);
    await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as any).port+'/tests/fixtures/credential-vault.html?local=1');
    const click=(name:string)=>page.getByRole('button',{name,exact:true}).click();
    const fill=(name:string,value:string)=>page.getByLabel(name,{exact:true}).fill(value);
    expect(await page.getByText('授权与设备').count()).toBe(0);
    expect(await page.getByText('打开个人密码串').count()).toBe(0);
    await fill('密码库口令',key);await click('解锁');
    await page.getByText(entry,{exact:true}).waitFor();
    expect(await page.getByText(/30 分钟|截止/).count()).toBe(0);
    await page.getByRole('button',{name:'收回',exact:true}).waitFor();
    const data=await f.vault.call('butler_credentials_list',{}) as any;
    const catalog=JSON.stringify(data);
    expect(data.records).toHaveLength(1);
    const [record]=data.records;
    expect(record).toMatchObject({name:entry,action:'butler_ssh_run'});
    expect(record).not.toHaveProperty('host');
    expect(record).not.toHaveProperty('account');
    const command={credentialId:record.id,command:'hostname'};
    await expect(f.vault.call('butler_ssh_run',{...command,host:'extra.invalid'})).rejects.toThrow();
    await expect(f.vault.call('butler_ssh_run',command)).resolves.toMatchObject({ok:true});
    expect(executePersonal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({host:'fixture.invalid',password:''}),{kind:'ssh',command:'hostname'});
    expect(f.records.size).toBe(0);
    await click('锁定');await fill('密码库口令',key);await click('解锁');
    await click('收回');
    await expect.poll(()=>page.getByRole('button',{name:'给 Agent 使用'}).isEnabled()).toBe(true);
    await expect(f.vault.call('butler_ssh_run',command)).rejects.toThrow();
    await expect(f.vault.call('butler_credentials_list',{})).resolves.toMatchObject({records:[],storage:'personal-keyring'});
    expect(executePersonal).toHaveBeenCalledTimes(1);
    const rendered=await page.evaluate(()=>JSON.stringify([document.body.innerHTML,localStorage,sessionStorage]));
    for(const value of [key,secret])expect(catalog+wire.join('')+rendered).not.toContain(value);
  }finally{await browser.close();await vite.close();db.close();await f.close();}
},90000);
