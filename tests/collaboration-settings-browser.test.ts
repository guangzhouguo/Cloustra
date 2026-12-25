import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import type {ServerSession,ServerCatalog} from '../src/shared/agent-workbench';
let vite:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await vite?.close();});
for(const width of [1440,390])it(`saves the target collaboration Server permissions, model and effort through UW at ${width}px`,async()=>{
 const page=await browser.newPage({viewport:{width,height:850}});page.setDefaultTimeout(6000);
 const id='11111111-1111-4111-8111-111111111111',host='22222222-2222-4222-8222-222222222222',base=`/computers/${host}`;
 const session:ServerSession={id,title:'Air 测试',projectId:null,cwd:'/fixture/air',model:'mini-fast',effort:'low',permissionMode:'workspace',state:'completed',messages:[],pending:[],nativeThreadId:'original',turnId:null,inferenceSource:'owner-brain',error:'',updatedAt:'now'};
 const catalog:ServerCatalog={connected:true,source:'owner-brain',account:'chatgpt',error:'',models:[{id:'mini-fast',name:'Mini Fast',defaultEffort:'low',efforts:['low','high','max'],isDefault:true},{id:'mini-deep',name:'Mini Deep',defaultEffort:'medium',efforts:['medium','xhigh','max'],isDefault:false}]};
 const settings:unknown[]=[],sends:unknown[]=[],wrong:string[]=[],connects:unknown[]=[];
 await page.addInitScript(({target})=>{(window as any).cloustraCollaboration={embedded:true,devices:async()=>({accountId:'owner',currentHostId:'mini',brainId:'mini',devices:[{id:target,name:'Air',online:true}]}),open:async()=>({kind:'web',hostId:target,url:location.origin+`/computers/${target}/settings-fixture`}),close:async()=>{},layout:async()=>{}};},{target:host});
 const fixture=await readFile('tests/fixtures/collaboration-session.html','utf8');
 await page.route('**/settings-fixture',r=>r.fulfill({contentType:'text/html',body:fixture.replace('</body>',`<script>parent.postMessage({type:'cloustra-collaboration-ready',hostId:'${host}'},location.origin)</script></body>`)}));
 await page.route('**/api/**',async r=>{
  const path=new URL(r.request().url()).pathname,scoped=path.startsWith(base+'/'),p=scoped?path.slice(base.length):path;let value:unknown={};
  if(p.startsWith('/api/codex-server')&&!scoped)wrong.push(path);
  if(p==='/api/codex-server')value={catalog:{...catalog,models:[{...catalog.models[0],id:'other-supply',name:'Other supply'}]},projects:[],sessions:[session]};
  else if(p.endsWith('/connect')){connects.push(r.request().postDataJSON());value=catalog;}
  else if(p.endsWith('/settings')){settings.push(r.request().postDataJSON());Object.assign(session,r.request().postDataJSON());value=session;}
  else if(p.endsWith('/messages')){sends.push(r.request().postDataJSON());const body=r.request().postDataJSON();session.messages.push({id:body.requestId,role:'user',text:body.text});value=session;}
  else if(p===`/api/codex-server/sessions/${id}`)value=session;
  else if(p.startsWith('/api/uw/codex/sessions/'))value={threadId:id,messages:[],tasks:[],session:{id,title:session.title},canSend:true};
  else if(p.includes('directory'))value={projects:[],sessions:[],observedAt:'now',sync:{available:true,note:''}};
  else if(p.includes('town-room-layout'))value={revision:0,layout:{}};
  else if(p.includes('town-layout'))value={revision:0,layout:null};
  await r.fulfill({json:value});
 });
 try{
  const home=origin+'/tests/fixtures/town-workspace.html';await page.goto(home);await page.addStyleTag({content:'#root{height:100dvh;display:flex;flex-direction:column}#root>.town-workspace{flex:1;min-height:0;height:auto}'});await page.getByRole('button',{name:'进入 协作中心',exact:true}).click();await page.getByRole('button',{name:/Air.*在线/}).click();
  const target=page.frameLocator('iframe[title="协作设备原房间和会话"]');await target.getByRole('button',{name:'会话设置',exact:true}).click();
  const model=target.getByLabel('Server 会话模型'),effort=target.getByLabel('Server 会话思考强度'),permission=target.getByLabel('Server 会话权限模式');
  await vi.waitFor(async()=>expect(await model.inputValue()).toBe('mini-fast'));
  await effort.selectOption('max');await model.selectOption('mini-deep');expect(await effort.inputValue()).toBe('max');
  await effort.selectOption('xhigh');await permission.selectOption('full-access');
  await target.getByRole('button',{name:'保存设置',exact:true}).click();await target.getByText('已保存，下一回合生效。',{exact:true}).waitFor();
  expect(settings).toEqual([{model:'mini-deep',effort:'xhigh',permissionMode:'full-access'}]);expect(connects.every(c=>(c as any).sessionId===id)).toBe(true);
  await target.getByRole('button',{name:'关闭会话设置',exact:true}).click();await target.getByRole('button',{name:'会话设置',exact:true}).click();
  await vi.waitFor(async()=>expect(await model.inputValue()).toBe('mini-deep'));expect(await effort.inputValue()).toBe('xhigh');expect(await permission.inputValue()).toBe('full-access');
  await target.getByRole('button',{name:'关闭会话设置',exact:true}).click();
  await vi.waitFor(async()=>expect(await target.getByRole('combobox',{name:'模型',exact:true,includeHidden:true}).inputValue()).toBe('mini-deep'),{timeout:4000});
  await target.getByLabel('发送给 Codex Server',{exact:true}).fill('按保存的设置执行');await target.getByRole('button',{name:'发送',exact:true}).click();await vi.waitFor(()=>expect(sends).toHaveLength(1));expect(sends[0]).toMatchObject({model:'mini-deep',effort:'xhigh'});
  expect(wrong).toEqual([]);expect(page.url()).toBe(home);
 }finally{await page.close();}
},30000);
