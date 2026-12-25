import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {randomUUID} from 'node:crypto';

it('mobile directory renders all connected devices and sends only scoped page IDs',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:840}});
  const source=randomUUID(),origin=randomUUID(),id=randomUUID(),work=randomUUID(),sent:unknown[]=[];
  await page.route('**/api/browser/pages',r=>r.fulfill({json:{directory:{localDelivery:sent.length?true:undefined,
   devices:[{id:origin,ref:'mini',name:'Mini',host:true,online:true},{id:source,ref:'air',name:'Air',online:true},
    {id:randomUUID(),ref:'mini',name:'Mini',online:true},{id:randomUUID(),ref:'air',name:'Air',online:true}],
   pages:[{id:randomUUID(),deviceId:origin,title:'登录页',site:'https://login.example.test',originId:origin,moved:false,online:true,transferring:true,transferExpiresAt:Date.now()+600000,canReturn:false,transferable:false},
    {id:work,deviceId:origin,title:'工作文档',site:'https://docs.example.test',originId:origin,moved:false,online:true,canReturn:false,transferable:true},
    {id,deviceId:source,title:'控制台',site:'https://example.test',originId:origin,moved:true,online:true,canReturn:true,transferable:true}]
  }}}));
  await page.route('**/api/browser/pages/send',r=>{sent.push(r.request().postDataJSON());return r.fulfill({json:{state:'committed'}});});
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as any).port+'/tests/fixtures/connected-pages.html');
  await page.getByText('网络归属 Mini · 在 Air 打开').waitFor({timeout:8000});
  expect(await page.getByRole('heading',{name:'Mini · 3 个网页'}).count()).toBe(1);
  expect(await page.getByText(/接管待确认，满 10 分钟自动退回/).count()).toBe(1);
  expect(await page.getByText(/^(Air|Mini) · 0 个网页/).count()).toBe(0);
  const picker=page.getByRole('combobox',{name:'发送到设备 · 工作文档'});
  expect(await page.getByRole('combobox').count()).toBe(1);
  expect(await picker.locator('option').allTextContents()).toEqual(['发送到设备…','Air']);
  expect(await page.getByRole('heading',{name:/邮局/}).count()).toBe(0);
  await picker.selectOption({label:'Air'},{timeout:5000});
  await page.getByText('请先更新网页所属主机，才能发送到目标设备的本机网络。').waitFor({timeout:5000});
  expect(sent).toEqual([]);
  await page.getByRole('button',{name:'返回原设备'}).click();
  await page.getByText('网页交接完成。').waitFor({timeout:5000});
  expect(sent).toEqual([{pageId:id,sourceId:source,destinationId:'origin'}]);
  await picker.selectOption({label:'Air'},{timeout:5000});
  await expect.poll(()=>sent).toEqual([{pageId:id,sourceId:source,destinationId:'origin'},{pageId:work,sourceId:origin,destinationId:source}]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 }finally{await browser.close();await vite.close();}
},25000);

it('separates only Post Office pages, describes unavailable devices and keeps remote host pages read-only in both languages',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:320,height:780}});
  const base='http://127.0.0.1:'+(vite.httpServer!.address() as any).port;
  const [mini,air,other,offline]=['Mini','Air','Desk','Laptop'].map(name=>{
   const id=randomUUID();return {id,name,url:base+'/computers/'+id+'/',online:name!=='Laptop'};
  });
  const peer=(name:string)=>({id:randomUUID(),ref:name,name,online:true});
  const sender={...peer(mini.name),host:true},receiver=peer(air.name),third=peer('Tablet');
  const tab=(title:string,deviceId:string,postOffice?:boolean)=>({id:randomUUID(),deviceId,title,site:'https://mail.google.com',
   originId:deviceId,moved:false,online:true,canReturn:false,transferable:true,postOffice});
  const remote={...receiver,id:randomUUID(),host:true};
  const mail=tab('主机收件箱',sender.id,true),mobile=tab('其他设备的邮局',remote.id,true);
  const sent:unknown[]=[];
  await page.addInitScript(path=>history.replaceState(null,'',path),mini.url);
  await page.route('**/api/account/session',r=>r.fulfill({json:{hostId:mini.id,hosts:[mini,air,other,offline],
   csrfToken:'fixture',session:{id:randomUUID()},account:{id:randomUUID()}}}));
  await page.route('**/api/browser/pages',r=>{
   const url=r.request().url();
   const directory=url===mini.url+'api/browser/pages'?{localDelivery:true,devices:[sender,receiver,third],pages:[tab('手动访问 Gmail',sender.id),mail]}
    :url===air.url+'api/browser/pages'?{devices:[remote],pages:[mobile]}
    :{devices:[{...peer(other.name),host:true}],pages:[]};
   return r.fulfill({json:{directory}});
  });
  await page.route('**/api/browser/pages/send',r=>{sent.push([r.request().url(),r.request().postDataJSON()]);return r.fulfill({json:{state:'committed'}});});
  await page.goto(base+'/tests/fixtures/connected-pages.html');
  const section=page.getByRole('region',{name:'邮局',exact:true});
  await section.getByText('其他设备的邮局').waitFor({timeout:8000});
  await section.getByText('网络归属 Mini · 在 Mini 打开',{exact:true}).waitFor({timeout:5000});
  expect(await section.getByText('网络归属 Air · 在 Air 打开',{exact:true}).count()).toBe(1);
  expect(await page.locator('.connected-pages > section:last-child h2').innerText()).toBe('邮局');
  expect(await section.locator('li').count()).toBe(2);
  expect(await section.getByText('手动访问 Gmail').count()).toBe(0);
  expect(await page.locator('li strong').allTextContents()).toEqual(['手动访问 Gmail','主机收件箱','其他设备的邮局']);
  expect(await section.getByRole('combobox').count()).toBe(1);
  const picker=section.getByRole('combobox',{name:'发送到设备 · 主机收件箱'});
  await expect.poll(()=>picker.locator('option:disabled').allTextContents()).toEqual(expect.arrayContaining(['Laptop · 离线','Desk · 未连接到 Mini 的网页服务']));
  expect(await picker.locator('option:enabled').allTextContents()).toEqual(expect.arrayContaining(['Air','Tablet']));
  await picker.evaluate((el:HTMLSelectElement,foreignId)=>{
   const target=el.querySelector<HTMLOptionElement>('option:disabled')!;
   target.value=foreignId;target.selected=true;el.dispatchEvent(new Event('change',{bubbles:true}));
  },remote.id);
  expect(await page.locator('.chrome-page-manager').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.evaluate("import('/src/client/language.ts').then(m=>m.applyViewLanguage('en'))");
  const english=page.getByRole('region',{name:'Post Office',exact:true}).getByRole('combobox',{name:'Send to device · 主机收件箱'});
  await english.waitFor({timeout:5000});
  expect(await english.locator('option:disabled').allTextContents()).toEqual(expect.arrayContaining(['Laptop · Offline','Desk · Not connected to the tab service on Mini']));
  expect(await page.locator('.chrome-page-manager').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(sent).toEqual([]);
  await english.selectOption({label:'Tablet'},{timeout:5000});
  await page.getByText('Web page transfer completed.').waitFor({timeout:5000});
  expect(sent).toEqual([[mini.url+'api/browser/pages/send',{pageId:mail.id,sourceId:sender.id,destinationId:third.id}]]);
 }finally{await browser.close();await vite.close();}
},25000);
