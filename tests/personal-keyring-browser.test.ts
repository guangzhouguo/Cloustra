import {prepareRecovery} from '../src/shared/web-password-crypto';
import type {WebPasswordStatus} from '../src/shared/web-passwords';
import {it,expect} from 'vitest';
import {chromium} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {webPasswordCall,type WebPasswordOperation} from '../src/shared/web-passwords';

it('opens on the keyring login, reveals a website password once unlocked and locks on account change',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'keyring-ui-')),binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
  const db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
  const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
  const local='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
  const master='fixture personal phrase',secret='fixture website secret',user='fixture-person',site='https://login.example.test';
  const calls:string[]=[];
  try{
    const html=await (await fetch(local+'/tests/fixtures/website-passwords.html')).text();
    for(const width of [320,1120]){
      const page=await browser.newPage({viewport:{width,height:740}}),session=crypto.randomUUID();
      page.setDefaultTimeout(5000);
      // The HTTP fixture has no direct HTTPS agent transport. Personal
      // passwords must still work through the account password service.
      const path=local+'/computers/'+binding.brainId+'/keyring';
      await page.route(path,r=>r.fulfill({body:html.replace('website-passwords.tsx','personal-keyring.tsx'),contentType:'text/html'}));
      await page.route('**/api/**',async route=>{
        const req=route.request();calls.push(req.postData()??'');
        if(req.url().endsWith('/account/session'))return route.fulfill({json:{account:{id:binding.accountId,brainId:binding.brainId,username:'fixture'},
          session:{id:session},hostId:binding.brainId,csrfToken:'fixture',hosts:[{id:binding.brainId,name:'Brain',url:local+'/computers/'+binding.brainId+'/'}]}});
        const call=webPasswordCall.parse(req.postDataJSON());expect(call.binding).toEqual(binding);
        return route.fulfill({json:db.dispatch(call.operation)});
      });
      await page.goto(path);
      const click=(name:string)=>page.getByRole('button',{name,exact:true}).click();
      const fill=(name:string,value:string)=>page.getByLabel(name,{exact:true}).fill(value);
      const savedRow=async(identity:string,state:string)=>{
        const row=page.getByRole('article').filter({hasText:identity});
        await row.getByText(state,{exact:true}).waitFor();
        expect(await row.locator('.pk-symbol svg').count()).toBe(1);
        expect(await row.locator('.pk-controls .pk-icon[aria-expanded=false]').count()).toBe(1);
        expect(await row.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
        return row;
      };
      await page.getByLabel('密码库口令',{exact:true}).waitFor();
      const language=async (lang:string)=>page.evaluate(value=>{
        localStorage.setItem('cloustra:language',value);
        window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:value}));
      },lang);
      await language('en');
      await page.getByLabel('Keychain password',{exact:true}).waitFor();
      await page.getByRole('heading',{name:'Personal keychain',exact:true}).waitFor();
      const english=await page.locator('body').innerText();
      expect(english).toContain('Encrypted sync with your host');
      expect(english).not.toMatch(/\b(?:passphrase|vault|brain)\b|[一-鿿]/i);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await language('zh-CN');
      await page.getByLabel('密码库口令',{exact:true}).waitFor();
      expect(await page.getByRole('button',{name:'打开个人密码串'}).count()).toBe(0);
      expect(await page.getByRole('button',{name:'查看密码'}).count()).toBe(0);
      if(width===1120){
        await fill('密码库口令','incorrect');await click('解锁');
        await page.getByRole('alert').waitFor();
        expect(await page.locator('body').innerText()).not.toContain(user);
        expect(await page.getByRole('button',{name:'查看密码'}).count()).toBe(0);
      }
      await fill('密码库口令',master);
      if(width===320){
        await fill('确认口令',master);await click('创建并解锁');
        await click('添加账号');await fill('网站地址',site+'/login');await click('查找网站');
        await fill('账号',user);await fill('密码',secret);await click('保存账号');
      }else{
        await click('解锁');
        const entry=await savedRow(site,'网站入口已保存');
        expect(await entry.getByText('密码已保存',{exact:true}).count()).toBe(0);
        expect(await page.getByText(user,{exact:true}).count()).toBe(0);
        await entry.getByRole('button',{name:'更多操作'}).click();
        await click('移除网站入口');
        await page.getByText('移除目录入口后，网站账号仍会保留。').waitFor();
        await click('取消');
        await entry.getByRole('button',{name:/查看账号/}).click();
      }
      const account=await savedRow(user,'密码已保存');
      expect(await account.getByRole('button',{name:'查看密码'}).count()).toBe(0);
      expect(await page.locator('body').innerText()).not.toContain(secret);
      await language('en');
      await account.getByRole('button',{name:'More actions'}).click();
      await account.getByRole('button',{name:'Edit alias'}).waitFor();
      // The second viewport reopens the alias saved by the first one.
      expect((await page.locator('body').innerText()).match(/[一-鿿]+/g)).toEqual(width===320?null:['工作']);
      expect(await account.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      await account.getByRole('button',{name:'More actions'}).click();
      await click('Back to list');
      await fill('Search keychain','website');
      await page.getByRole('button',{name:'View accounts · '+site}).click();
      await language('zh-CN');
      await account.getByText('密码已保存',{exact:true}).waitFor();
      if(width===320){
        await click('更多操作');await click('修改别名');await fill('账号别名','工作');await click('保存名称');
        await page.getByText('工作',{exact:true}).waitFor();
        await click('返回目录');await savedRow(site,'密码已保存');
        expect(await page.getByRole('button',{name:'管理恢复码'}).count()).toBe(0);
        // A previously configured recovery code remains usable after the UI change.
        const old=await prepareRecovery(binding,db.dispatch({action:'status'}) as WebPasswordStatus,master,async op=>db.dispatch(op));
        await old.activate();const code=old.code;
        await click('锁定');await click('使用恢复码');
        await fill('恢复码',code);await click('解锁');await page.getByRole('button',{name:/login\.example\.test/}).click();
        await page.getByText('工作',{exact:true}).waitFor();
        await click('锁定');
        expect(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.body.innerHTML]))+calls.join('')).not.toContain(code);
        await fill('密码库口令',master);await click('解锁');
        await page.getByRole('button',{name:/login\.example\.test/}).click();
      }
      await click('更多操作');await click('查看密码');
      await page.getByText(secret,{exact:true}).waitFor();
      expect(await page.getByLabel('再次输入密码库口令',{exact:true}).count()).toBe(0);
      expect(await page.getByRole('region',{name:'个人密码串'}).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      await page.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:account-change'})));
      await page.getByLabel('密码库口令',{exact:true}).waitFor();
      expect(await page.getByText(secret,{exact:true}).count()).toBe(0);
      expect(await page.getByRole('button',{name:'查看密码'}).count()).toBe(0);
      const storage=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.body.innerHTML]));
      for(const term of [master,secret,user,site])expect(storage+calls.join('')).not.toContain(term);
      await page.close();
    }
  }finally{await browser.close();await vite.close();db.close();await rm(dir,{recursive:true,force:true});}
},30000);

it('unlocks the model editor without loading the directory, trusting a device or granting agent access',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'keyring-model-ui-')),binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
  const db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
  const vite=await createServer({server:{host:'127.0.0.1',port:0,watch:null,hmr:false},logLevel:'silent'});await vite.listen();
  const local='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
  const master='fixture model phrase',actions:string[]=[];
  try{
    const page=await browser.newPage({viewport:{width:320,height:740}});
    const html=await (await fetch(local+'/tests/fixtures/website-passwords.html')).text();
    await page.route(local+'/tests/unlock?unlockOnly',r=>r.fulfill({body:html.replace('website-passwords.tsx','personal-keyring.tsx'),contentType:'text/html'}));
    await page.exposeFunction('operation',(op:WebPasswordOperation)=>{
      actions.push(op.action);return db.dispatch(op);
    });
    await page.addInitScript(binding=>{
      const w=window as any;
      w.cloustraPersonalKeyring={
        connect:async()=>({binding,handle:'fixture',owner:'fixture-owner'}),
        send:async(_:string,op:unknown)=>op===null?true:w.operation(op),
        websiteTrusted:()=>w.operation({action:'trusted'}),
        trustWebsite:()=>w.operation({action:'trust'}),
      };
    },binding);
    await page.goto(local+'/tests/unlock?unlockOnly');
    const field=page.getByLabel('密码库口令',{exact:true}),editor=page.getByTestId('unlocked');
    await field.waitFor();
    expect(await field.evaluate(e=>e===document.activeElement)).toBe(true);
    expect(await editor.count()).toBe(0);
    await field.fill(master);
    await page.getByLabel('确认口令').fill(master);
    await page.getByRole('button',{name:'创建并解锁'}).click();
    await editor.waitFor();
    expect(await editor.innerText()).toBe('fixture-owner · function');
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    expect(actions.filter(action=>action!=='status')).toEqual(['initialize']);
    await page.evaluate(()=>window.dispatchEvent(new Event('cloustra:keyring-lock')));
    await field.waitFor();
    expect(await editor.count()).toBe(0);
    await field.fill('wrong');
    await page.getByRole('button',{name:'解锁'}).click();
    await page.getByRole('alert').waitFor();
    expect(await editor.count()).toBe(0);
    await field.fill(master);
    await page.getByRole('button',{name:'解锁'}).click();
    await editor.waitFor();
    // One read for the recovery-code indicator, no directory or agent operations.
    expect(actions.filter(action=>action!=='status')).toEqual(['initialize','list']);
    await page.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:account-change'})));
    await field.waitFor();
    expect(await editor.count()).toBe(0);
  }finally{await browser.close();await vite.close();db.close();await rm(dir,{recursive:true,force:true});}
},60000);
