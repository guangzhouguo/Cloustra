import {expect,it} from 'vitest';
import {chromium} from 'playwright-core';
import {createServer} from 'vite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {createFormOffer,openWebsiteFill} from '../src/shared/website-fill';
import {openWebsitePasswords,type PasswordTransport,type WebsiteLogin} from '../src/shared/web-password-crypto';
import {webPasswordCall,type WebPasswordStatus} from '../src/shared/web-passwords';

it('selects a single site account, confirms changes, and refuses stale or cancelled fills on a phone',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'website-picker-')),binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
 const site='https://login.example.test',phrase='synthetic picker phrase';
 const first={username:'work@example.test',password:'synthetic first'},second={username:'private@example.test',password:'synthetic second'};
 const db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
 const send:PasswordTransport=async op=>db.dispatch(op);
 const vault=await openWebsitePasswords(binding,site,await send({action:'status'}) as WebPasswordStatus,phrase,send);
 await vault.save(first,[],'办公室');await vault.save(second,[]);
 const vite=await createServer({server:{host:'127.0.0.1',port:0,watch:null,hmr:false},logLevel:'silent',
  optimizeDeps:{entries:['tests/fixtures/website-passwords.html'],include:['react','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','zod','fflate','@noble/hashes/sha2.js','@noble/hashes/utils.js']}});
 await vite.listen();
 const local='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const ui=await browser.newPage({viewport:{width:320,height:680},isMobile:true,hasTouch:true});ui.setDefaultTimeout(8000);
  const sessionId=crypto.randomUUID(),tab=crypto.randomUUID(),lease=crypto.randomUUID(),doc=crypto.randomUUID();
  const fills:WebsiteLogin[]=[];
  const {offer,privateKey}=await createFormOffer();
  let prepared=0,resume=()=>{},delay=false;
  const gate=new Promise<void>(resolve=>{resume=resolve;});
  await ui.route('**/api/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   if(path.endsWith('/api/account/session'))return route.fulfill({json:{account:{id:binding.accountId,brainId:binding.brainId},session:{id:sessionId},hostId:binding.brainId,csrfToken:'fixture-csrf',hosts:[{id:binding.brainId,name:'Brain',url:local+'/computers/'+binding.brainId+'/'}]}});
   if(path==='/api/account/website-passwords'){
    const request=webPasswordCall.parse(req.postDataJSON());expect(request.binding).toEqual(binding);
    return route.fulfill({json:await send(request.operation)});
   }
   if(path.endsWith('/api/browser/chrome/website-fill')){
    const input=req.postDataJSON();expect(input).toMatchObject({tabId:tab,leaseId:lease,documentId:doc,origin:site});
    if(input.action==='prepare'){prepared++;if(delay)await gate;return route.fulfill({json:offer});}
    fills.push(await openWebsiteFill(privateKey,input));return route.fulfill({json:{filled:true}});
   }
   return route.fulfill({status:404});
  });
  const path='/computers/'+binding.brainId+'/test',html=await (await fetch(local+'/tests/fixtures/website-passwords.html')).text();
  await ui.route(local+path+'?**',r=>r.fulfill({body:html,contentType:'text/html'}));
  await ui.goto(local+path+'?t='+tab+'&l='+lease+'&d='+doc);
  const open=async()=>{
   await ui.getByRole('button',{name:'网页密码',exact:true}).click();
   await ui.getByLabel('密码库口令',{exact:true}).fill(phrase);
   await ui.getByRole('button',{name:'解锁此网站的账号'}).click();
   await ui.getByRole('group',{name:first.username}).waitFor();
  };
  await open();
  const search=ui.getByRole('searchbox',{name:'搜索本站账号'});
  await search.fill('办公室');expect(await ui.getByRole('group').count()).toBe(1);
  expect(await ui.getByRole('dialog').evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
  const work=ui.getByRole('group',{name:first.username}),next={...first,password:'synthetic changed'};
  await work.getByRole('button',{name:'编辑账号'}).click();
  await ui.getByLabel('账号别名',{exact:true}).fill('项目工作');
  await ui.getByRole('button',{name:'保存到主机'}).click();
  await work.getByText('项目工作').waitFor();
  await work.getByRole('button',{name:'编辑账号'}).click();
  await ui.getByLabel('网站密码',{exact:true}).fill(next.password);
  await ui.getByRole('button',{name:'保存到主机'}).click();
  await ui.getByRole('heading',{name:'确认更新密码'}).waitFor();
  const existing=async()=>vault.read((await vault.list()).find(r=>r.username===first.username)!);
  expect(await existing()).toEqual(first);
  await ui.getByRole('button',{name:'确认更新'}).click();await work.getByText('项目工作').waitFor();expect(await existing()).toEqual(next);
  await vault.remove((await vault.list()).find(r=>r.username===second.username)!);
  await ui.getByRole('group',{name:second.username}).getByRole('button',{name:'填入账号和密码'}).click();
  await ui.getByText('此账号已在其他设备更新或删除',{exact:false}).waitFor();
  expect(prepared).toBe(0);expect(await ui.getByRole('group').count()).toBe(1);
  // Closing the picker before the host issues an offer cancels the fill.
  delay=true;await work.getByRole('button',{name:'填入账号和密码'}).click();
  await expect.poll(()=>prepared).toBe(1);
  await ui.getByRole('button',{name:'关闭网页密码'}).click();resume();delay=false;
  await open();expect(fills).toHaveLength(0);
  await work.getByRole('button',{name:'填入账号和密码'}).click();
  await ui.getByText('账号和密码已填入主机上的网页，请点登录继续。').waitFor();
  expect(fills).toEqual([next]);
 }finally{await browser.close();await vite.close();db.close();await rm(dir,{recursive:true,force:true});}
},40000);
