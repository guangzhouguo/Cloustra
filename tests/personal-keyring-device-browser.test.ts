import {it,expect} from 'vitest';
import {chromium} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {webPasswordOperation,type WebPasswordStatus} from '../src/shared/web-passwords';
import {openDeviceWebsite} from '../src/shared/web-password-crypto';

it.each(['create','unlock'])('authorizes one-click website saves only when opted in during keyring %s',async mode=>{
  const dir=await mkdtemp(join(tmpdir(),'keyring-device-')),binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
  const db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
  const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const local='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
  const phrase='local fixture for keyring',origin='https://login.example.test';
  const login={username:'synthetic user',password:'synthetic login password'};
  const calls:string[]=[];
  let offered=0,fail=false,saved=false,grant:string|undefined,trustedStatus:WebPasswordStatus|undefined;
  const send=(op:unknown)=>{
    if((op as {action?:string})?.action==='agent-access'){
     // Website trust and password rotation are independent of Agent grants.
     expect(op).toEqual({action:'agent-access',input:{action:'status',sudo:true,continuous:true}});
     return {paused:true,continuous:true,hostEnabled:false,hostSupported:true,grants:[]};
    }
    const value=webPasswordOperation.parse(op);
    calls.push(JSON.stringify(value));return db.dispatch(value);
  };
  try{
    const page=await browser.newPage({viewport:{width:380,height:750}});
    page.setDefaultTimeout(6000);
    const html=await (await fetch(local+'/tests/fixtures/website-passwords.html')).text();
    const manager=local+'/fixture-keyring',offer=local+'/fixture-offer';
    await page.route(manager,r=>r.fulfill({body:html.replace('website-passwords.tsx','personal-keyring.tsx'),contentType:'text/html'}));
    await page.route(offer,r=>r.fulfill({body:html.replace('tests/fixtures/website-passwords.tsx','src/client/web-passwords/desktop.tsx'),contentType:'text/html'}));
    await page.exposeFunction('fixtureOperation',send);
    await page.exposeFunction('fixtureTrust',(handle:string,status:WebPasswordStatus,token:string)=>{
      offered++;
      if(fail)return false;
      expect(handle).toBe('keyring');
      expect(status).toEqual(db.dispatch({action:'status'}));
      grant=token;trustedStatus=status;return true;
    });
    await page.exposeFunction('fixtureTrusted',()=>!!grant&&
      trustedStatus?.check?.iv===(db.dispatch({action:'status'}) as WebPasswordStatus).check?.iv);
    await page.exposeFunction('fixtureOffer',(action:string,value:unknown)=>{
      if(action==='read')return login;
      if(action==='send')return send(value);
      if(action==='device-load')return grant;
      if(action==='finish')saved=true;
    });
    await page.addInitScript(({binding,origin})=>{
      const w=window as any;
      w.cloustraPersonalKeyring={
        connect:async()=>({binding,handle:'keyring',owner:'fixture'}),
        send:async(_:string,op:unknown)=>op===null?true:w.fixtureOperation(op),
        websiteTrusted:w.fixtureTrusted,trustWebsite:w.fixtureTrust,
      };
      w.cloustraWebPassword={
        context:async()=>({binding,origin,handle:'offer',submitted:true,asking:true,muted:false}),
        request:(_:string,action:string,value:unknown)=>w.fixtureOffer(action,value),
        onDisplay:()=>{},onHighlight:()=>{},
      };
    },{binding,origin});

    const click=(name:string)=>page.getByRole('button',{name,exact:true}).click();
    const inputPhrase=(value=phrase)=>page.getByLabel('密码库口令',{exact:true}).fill(value);
    const trust=page.getByRole('checkbox',{name:/信任这台电脑/});
    await page.goto(manager);
    await inputPhrase();
    expect(await trust.isChecked()).toBe(false);
    await page.getByLabel('确认口令').fill(phrase);
    if(mode==='create'){
      await trust.check();await click('创建并解锁');
    }else{
      await click('创建并解锁');await click('锁定');
      expect(offered).toBe(0);
      await inputPhrase('wrong');await trust.check();await click('解锁');
      await page.getByRole('alert').waitFor();
      expect(offered).toBe(0);
      expect(await page.getByRole('button',{name:'使用恢复码'}).count()).toBe(0);
      fail=true;
      await inputPhrase();await trust.check();await click('解锁');
      await page.getByText(/未能确认网页密码授权/).waitFor();
      await click('锁定');expect(offered).toBe(1);expect(!!grant).toBe(false);
      fail=false;
      await inputPhrase();await trust.check();await click('解锁');
    }
    await page.getByText(/已信任这台电脑/).waitFor();
    expect(offered).toBe(mode==='create'?1:2);expect(!!grant).toBe(true);
    await click('锁定');await page.getByLabel('密码库口令',{exact:true}).waitFor();
    expect(await trust.count()).toBe(0);
    await page.goto(offer);
    await click('保存');
    await expect.poll(()=>saved).toBe(true);
    expect(await page.getByLabel('密码库口令').count()).toBe(0);
    const status=db.dispatch({action:'status'}) as WebPasswordStatus;
    const vault=await openDeviceWebsite(binding,origin,status,grant!,async op=>send(op));
    const [row]=await vault.list();
    expect(await vault.readCurrent(row)).toEqual(login);
    const memory=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.body.innerHTML]));
    for(const text of [phrase,login.password,grant!])expect((calls.join('')+memory).includes(text)).toBe(false);
    if(mode==='unlock'){
      const changed='changed local keyring fixture',oldGrant=grant!;
      await page.goto(manager);
      await inputPhrase();await click('解锁');
      await click('修改密码库口令');
      const field=(name:string)=>page.getByLabel(name,{exact:true});
      await field('当前口令').fill(phrase);
      await field('新口令').fill(changed);await field('确认新口令').fill(changed);
      await click('修改并锁定');
      await field('密码库口令').waitFor();
      expect(calls.filter(value=>JSON.parse(value).action==='change-password')).toHaveLength(1);
      expect(await trust.isChecked()).toBe(false);
      await expect(openDeviceWebsite(binding,origin,status,oldGrant,async op=>send(op))).rejects.toThrow();
      await inputPhrase();await click('解锁');
      await page.getByRole('alert').waitFor();
      expect(await page.getByRole('button',{name:/login\.example\.test/}).count()).toBe(0);
      await inputPhrase(changed);await trust.check();await click('解锁');
      await page.getByText(/已信任这台电脑/).waitFor();
      expect(grant!==oldGrant).toBe(true);
      await page.getByRole('button',{name:/login\.example\.test/}).click();
      await page.getByText(login.username,{exact:true}).waitFor();
      await click('更多操作');await click('查看密码');
      await page.getByText(login.password,{exact:true}).waitFor();
      await click('锁定');
      await field('密码库口令').waitFor();
      const after=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.body.innerHTML]));
      for(const hidden of [phrase,changed,login.password,oldGrant,grant!])expect((calls.join('')+after).includes(hidden)).toBe(false);
    }
  }finally{await browser.close();await vite.close();db.close();await rm(dir,{recursive:true,force:true});}
},30000);
