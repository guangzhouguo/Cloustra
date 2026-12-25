import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
let vite:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await vite?.close();});
it.each([true,false])('offers host webmail first and keeps protocol authorization under advanced settings (Google OAuth: %s)',async google=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  page.setDefaultTimeout(6000);
  const unexpected:string[]=[];
  await page.route('**/*',route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin===origin&&request.method()==='GET'){
    if(!url.pathname.startsWith('/api/'))return route.continue();
    if(url.pathname==='/api/mail/accounts')return route.fulfill({json:{accounts:[],webRooms:[]}});
    if(url.pathname==='/api/mail/capabilities')return route.fulfill({json:{available:true,canConfigure:true,providers:[{id:'gmail',name:'Gmail'},{id:'qq',name:'QQ 邮箱'}],oauth:{google,microsoft:false}}});
   }
   unexpected.push(url.pathname);
   return route.abort();
  });
  await page.goto(origin+'/tests/fixtures/mail-workspace.html');
  await page.getByRole('button',{name:'添加第一个邮箱'}).click();
  const dialog=page.getByRole('dialog',{name:'连接邮箱'}),button=(name:string)=>dialog.getByRole('button',{name,exact:true});
  await button('QQ 邮箱').click();
  const advanced=dialog.getByText('高级设置 · 连接邮件客户端',{exact:true});
  expect(await button('网页登录').isVisible()).toBe(true);
  expect(await dialog.getByLabel('客户端授权码',{exact:true}).isVisible()).toBe(false);
  expect(await dialog.getByText('登录后自动收信',{exact:true}).count()).toBe(0);
  await advanced.click();
  expect(await dialog.getByLabel('客户端授权码',{exact:true}).isVisible()).toBe(true);
  expect(await dialog.getByRole('checkbox',{name:/允许 Agent/}).isChecked()).toBe(false);
  expect(await dialog.getByRole('link',{name:'前往 QQ 邮箱'}).getAttribute('href')).toBe('https://mail.qq.com/');
  await button('Gmail').click();
  expect(await button('网页登录').isVisible()).toBe(true);
  expect(await button('使用 Google 登录').isVisible()).toBe(false);
  await advanced.click();
  expect(await button('使用 Google 登录').isVisible()).toBe(google);
  expect(await dialog.getByLabel('应用专用密码',{exact:true}).isVisible()).toBe(false);
  if(!google){
   await dialog.getByText(/尚未配置云舱的 Google 登录|尚未开通 Google 登录/).waitFor();
   await dialog.getByText('使用应用专用密码连接（备用）',{exact:true}).click();
   expect(await dialog.getByLabel('应用专用密码',{exact:true}).isVisible()).toBe(true);
  }
  expect(unexpected).toEqual([]);
 }finally{await page.close();}
},20000);
async function fixture(page:Page,oauth:boolean,setup=false){
 page.setDefaultTimeout(6000);
 const posts:Array<{path:string;body:any}>=[];
 await page.route('**/api/mail/**',route=>{const path=new URL(route.request().url()).pathname;if(route.request().method()==='POST')posts.push({path,body:route.request().postDataJSON()});return route.fulfill({json:path.endsWith('/start')?{flowId:'11111111-1111-4111-8111-111111111111',authorizationUrl:'https://accounts.google.com/o/oauth2/v2/auth',expiresAt:'2099-01-01T00:00:00Z'}:path.endsWith('/status')?{status:'pending'}:{id:'11111111-1111-4111-8111-111111111111',address:'owner@gmail.com'}});});
 await page.addInitScript(()=>{window.open=(()=>({opener:null,close(){},location:{href:''}})) as any;});
 await page.goto(origin+'/tests/fixtures/mail-connect-public.html?oauth='+oauth+(setup?'&setup':''));await page.getByRole('dialog',{name:'连接邮箱',exact:true}).waitFor();return posts;
}
it('makes Google login the Gmail entry and starts configured HTTPS OAuth from a paired device',async()=>{
 const page=await browser.newPage();try{const posts=await fixture(page,true),login=page.getByRole('button',{name:'使用 Google 登录',exact:true});await login.waitFor();expect(await login.isEnabled()).toBe(true);
 expect(await page.getByLabel('应用专用密码',{exact:true}).isVisible()).toBe(false);
 await page.getByText('使用应用专用密码连接（备用）',{exact:true}).click();
 expect(await page.getByLabel('应用专用密码',{exact:true}).isVisible()).toBe(true);
 await login.click();await page.getByRole('link',{name:'打开授权页面',exact:true}).waitFor();expect(posts).toEqual([{path:'/api/mail/oauth/start',body:{provider:'google'}}]);}finally{await page.close();}
},20000);
it('opens Google in the system browser without a blank tab or a second flow on retry',async()=>{
 const page=await browser.newPage();
 try{
  await page.addInitScript(()=>{
   const w=window as any;
   w.googleCalls=[];
   w.cloustraMailOAuth={openGoogle:async(url:string)=>{w.googleCalls.push(url);return w.googleCalls.length>1;}};
  });
  const posts=await fixture(page,true);
  await page.evaluate(()=>{window.open=()=>{throw Error('unexpected embedded popup');};});
  await page.getByRole('button',{name:'使用 Google 登录'}).click();
  await page.getByRole('alert').waitFor();
  await page.getByRole('button',{name:'重新打开 Google 登录页'}).click();
  await page.getByRole('alert').waitFor({state:'hidden'});
  expect(await page.evaluate(()=>(window as any).googleCalls)).toEqual(Array(2).fill('https://accounts.google.com/o/oauth2/v2/auth'));
  expect(posts).toEqual([{path:'/api/mail/oauth/start',body:{provider:'google'}}]);
 }finally{await page.close();}
},20000);
it('keeps app passwords opt-in and explains how to sign in on the host when remote OAuth is unavailable',async()=>{
 const page=await browser.newPage();
 try{
  const posts=await fixture(page,false);
  expect(await page.getByLabel('应用专用密码',{exact:true}).isVisible()).toBe(false);
  await page.getByText(/请在主机的邮局/).waitFor();
  await page.getByText('使用应用专用密码连接（备用）',{exact:true}).click();
  expect(await page.getByRole('button',{name:'使用 Google 登录',exact:true}).count()).toBe(0);
  await page.getByLabel('邮箱地址',{exact:true}).fill('owner@gmail.com');
  const link=page.getByRole('link',{name:'生成应用专用密码'});
  expect(await link.getAttribute('href')).toBe('https://myaccount.google.com/apppasswords');
  expect(await link.getAttribute('rel')).toContain('noreferrer');
  await page.getByLabel('应用专用密码',{exact:true}).fill('ordinary-password');
  await page.getByRole('button',{name:'连接账号',exact:true}).click();
  await page.getByRole('alert').waitFor();
  expect(posts).toEqual([]);
  await page.getByLabel('应用专用密码',{exact:true}).fill('abcd efgh ijkl mnop');
  await page.getByRole('button',{name:'连接账号',exact:true}).click();
  await page.getByText('已连接',{exact:true}).waitFor();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({path:'/api/mail/accounts',body:{password:'abcdefghijklmnop',input:{provider:'gmail',address:'owner@gmail.com',agentEnabled:false}}});
 }finally{await page.close();}
},20000);

it('requests local setup without posting a file, login password or email and returns to Google login',async()=>{
 const page=await browser.newPage();
 try{
  await page.addInitScript(()=>{(window as any).cloustraMailOAuth={openGoogle:async()=>true};});
  const posts=await fixture(page,false,true);
  await page.getByText('首次配置 Google 登录（维护者）',{exact:true}).click();
  await page.getByRole('button',{name:'选择客户端文件并登录'}).click();
  await page.getByRole('button',{name:'重新打开 Google 登录页'}).waitFor();
  expect(posts).toEqual([{path:'/api/mail/oauth/start',body:{provider:'google',setupDesktop:true}}]);
  expect(await page.getByLabel('应用专用密码',{exact:true}).isVisible()).toBe(false);
 }finally{await page.close();}
},20000);
it('does not carry consent for Agent access into a different mailbox provider',async()=>{
 const page=await browser.newPage();
 try{
  const posts=await fixture(page,false);
  await page.getByRole('button',{name:'QQ 邮箱'}).click();
  const consent=page.getByRole('checkbox',{name:/允许 Agent/});
  await consent.check();
  await page.getByRole('button',{name:'Gmail',exact:true}).click();
  await page.getByText('使用应用专用密码连接（备用）',{exact:true}).click();
  expect(await consent.isChecked()).toBe(false);
  expect(posts).toEqual([]);
 }finally{await page.close();}
},20000);
it('checks the QQ authorization code locally and keeps Agent access opt-in on connection',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  const posts=await fixture(page,false);
  await page.getByRole('button',{name:'QQ 邮箱'}).click();
  await page.getByLabel('邮箱地址',{exact:true}).fill('qq@example.test');
  const code=page.locator('input[type=password]');
  await code.fill('123456');
  const connect=page.getByRole('button',{name:'连接账号'});
  await connect.click();
  expect(posts).toHaveLength(0);
  await page.getByRole('alert').waitFor();
  await code.fill('abcd efgh ijkl mnop');
  await connect.click();
  await page.getByText('已连接',{exact:true}).waitFor();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({path:'/api/mail/accounts',body:{password:'abcdefghijklmnop',input:{provider:'qq',address:'qq@example.test',agentEnabled:false}}});
 }finally{await page.close();}
},20000);

it.each(['qq','gmail'])('reconnects an expired %s in place without removing it or changing Agent permissions',async provider=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 const id='11111111-1111-4111-8111-111111111111',address='reader@'+provider+'.com';
 const writes:{path:string;input:Record<string,unknown>}[]=[];
 let connected=false;
 const more=page.getByRole('button',{name:'加载更多邮件'});
 const cursors:string[]=[];
 const account=()=>({id,address,provider,label:'图书馆',agentEnabled:true,revision:connected?2:1,authMethod:'password',status:connected?'ready':'needs-login'});
 try{
  page.setDefaultTimeout(5000);
  await page.route('**/api/**',route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   if(req.method()!=='GET'){
    writes.push({path,input:req.postDataJSON()});
    if(path==='/api/mail/accounts'&&req.method()==='POST'){
     connected=true;return route.fulfill({json:account()});
    }
    return route.abort();
   }
   if(path==='/api/mail/capabilities')return route.fulfill({json:{available:true,canConfigure:true,providers:[{id:provider,name:provider}],oauth:{google:false,microsoft:false}}});
   if(path==='/api/mail/accounts')return route.fulfill({json:{accounts:[account()]}});
   if(path.endsWith('/folders'))return route.fulfill({json:{items:[{id:'inbox',role:'inbox',name:'收件箱'}]}});
   if(path.endsWith('/messages')){
    const cursor=new URL(req.url()).searchParams.get('cursor');
    if(cursor)cursors.push(cursor);
    const items=Array.from({length:20},(_,n)=>{
     const num=n+(cursor?20:0);
     return {id:'letter-'+num,subject:'Mail '+num,from:[],to:[],folderId:'inbox',preview:connected?'Updated':'Cached'};
    });
    return route.fulfill({json:{items,cursor:connected?'current':'old'}});
   }
   return route.fulfill({json:{items:[],cursor:null}});
  });
  await page.goto(origin+'/tests/fixtures/mail-workspace.html');
  await more.click();
  await page.getByText('Mail 39',{exact:true}).waitFor();
  await page.getByRole('button',{name:'重新授权',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'连接邮箱'});
  const field=dialog.getByLabel('邮箱地址',{exact:true});
  expect(await field.inputValue()).toBe(address);
  expect(await field.isEditable()).toBe(false);
  expect(await dialog.getByRole('checkbox',{name:/Agent/}).count()).toBe(0);
  await dialog.getByLabel(provider==='qq'?'客户端授权码':'应用专用密码',{exact:true}).fill('abcdefghijklmnop');
  await dialog.getByRole('button',{name:'连接账号'}).click();
  await dialog.waitFor({state:'detached'});
  await page.getByText('Updated',{exact:true}).first().waitFor();
  await more.click();
  await expect.poll(()=>cursors.length).toBeGreaterThanOrEqual(2);
  expect(cursors.at(-1)).toBe('current');
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({path:'/api/mail/accounts',input:{reconnectAccountId:id,input:{provider,address}}});
  expect(await page.getByRole('combobox',{name:'邮箱账号'}).inputValue()).toBe(id);
 }finally{await page.close();}
},20000);
