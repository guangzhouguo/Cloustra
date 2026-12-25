import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {createServer as createHttpServer,type Server} from 'node:http';
import {execFileSync} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import express from 'express';
import {chromium,webkit,type Browser,type Page} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';

const threadA='11111111-1111-4111-8111-111111111111',threadB='33333333-3333-4333-8333-333333333333',project='44444444-4444-4444-8444-444444444444';
let home:string,source:string,documents:UwDocuments,api:Server,vite:ViteDevServer,chrome:Browser,safari:Browser,origin:string,sequence=0,archived=false;
const posts:Array<{path:string;threadId:string;body:unknown}>=[],sent:Array<{threadId:string;requestId:string}>=[];
let releaseSave:(()=>void)|null=null,holdSave=false;
beforeAll(async()=>{
 home=await mkdtemp(join(tmpdir(),'document-windows-'));source=join(home,'base.pdf');
 const python=resolve('.local/pdf-editor-venv/bin/python');execFileSync(python,['-c','import pymupdf,sys\nd=pymupdf.open();p=d.new_page(width=600,height=800);p.insert_text((40,60),"Document window fixture");d.save(sys.argv[1])',source]);
 documents=new UwDocuments({directory:join(home,'store'),python});
 const app=express();app.use(express.json({limit:'512kb'}));
 app.use((req,res,next)=>{if(req.method==='POST'){if(req.header('X-Butler-Token')!=='window-document-fixture')return res.sendStatus(403);posts.push({path:req.path,threadId:req.path.split('/')[5]??'',body:req.body});}next();});
 app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:project,name:'隔离测试',roots:[],nativeProjectId:null}],sessions:[threadA,threadB].map((id,i)=>({id,projectId:project,title:i?'会话 B':'会话 A',nativeThreadId:id,cwd:'/synthetic',agent:'codex',collaboration:'no_execute',archived:i?false:archived,updatedAt:'2026-10-22',summary:null})),observedAt:'2026-10-22',sync:{available:true,note:'synthetic'}}));
 app.use(async(req,_res,next)=>{if(req.path.endsWith('/save')&&holdSave){holdSave=false;await new Promise<void>(resolve=>{releaseSave=resolve;});}next();});
 app.use('/api/uw',uwDocumentRoutes({documents,send:async(threadId,request)=>{sent.push({threadId,requestId:request.requestId});return {id:'55555555-5555-4555-8555-555555555555',threadId,requestId:request.requestId,text:request.text,status:'accepted',turnId:'turn-fixture',createdAt:'2026-10-22',updatedAt:'2026-10-22',error:null};}}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 api=createHttpServer(app);await new Promise<void>(resolve=>api.listen(0,'127.0.0.1',resolve));
 vite=await createServer({server:{host:'127.0.0.1',port:0,proxy:{'/api':`http://127.0.0.1:${(api.address() as {port:number}).port}`}},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;
 chrome=await chromium.launch({channel:'chrome',headless:true});safari=await webkit.launch({headless:true});
 await mkdir('.local/floating-window-qa',{recursive:true});
},30000);
afterAll(async()=>{releaseSave?.();await chrome?.close();await safari?.close();await vite?.close();api?.closeAllConnections();if(api)await new Promise<void>(resolve=>api.close(()=>resolve()));if(home)await rm(home,{recursive:true,force:true});});
async function fixture(engine='chrome',pdfPath=source){
 archived=false;posts.length=0;sent.length=0;const path=join(home,`window-${++sequence}.pdf`);await copyFile(pdfPath,path);const doc=await documents.open(threadA,path);
 const context=await (engine==='webkit'?safari:chrome).newContext({viewport:{width:1440,height:1100},hasTouch:true});context.setDefaultTimeout(5000);
 const page=await context.newPage();await page.goto(origin+`/tests/fixtures/document-window.html?document=${doc.id}`);await page.getByRole('button',{name:'打开原文件',exact:true}).click();
 await page.waitForFunction(()=>{const image=document.querySelector<HTMLImageElement>('.uw-document-page>img');return !!image?.complete&&image.naturalWidth>0;});
 return {context,page,doc,path};
}
async function stroke(page:Page,y=.16,endY=y){const r=(await page.locator('.uw-document-page').boundingBox())!;await page.mouse.move(r.x+r.width*.2,r.y+r.height*y);await page.mouse.down();await page.mouse.move(r.x+r.width*.4,r.y+r.height*endY,{steps:8});await page.mouse.up();}

// Wait for the actual host save. Rendering the PDF can outlast a short UI poll.
function hostSave(page:Page){
 return page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.endsWith('/save'),{timeout:15000});
}

it.each(['chrome','webkit'])('keeps real annotations and their original session across background navigation and popout (%s)',async engine=>{
 const {context,page,doc,path}=await fixture(engine);
 try{
  const handle=page.getByRole('button',{name:'移动窗口',exact:true});
  await handle.dispatchEvent('pointerdown',{pointerId:97,pointerType:'touch',isPrimary:true,button:0,clientX:400,clientY:140});await handle.dispatchEvent('pointermove',{pointerId:97,pointerType:'touch',isPrimary:true,clientX:380,clientY:130});await handle.dispatchEvent('pointercancel',{pointerId:97,pointerType:'touch',isPrimary:true});
  await page.getByRole('button',{name:'自由画笔',exact:true}).click();await stroke(page);await stroke(page,.21);
  expect(await page.locator('.uw-document-ink').count()).toBe(2);
  await page.getByRole('button',{name:'撤销',exact:true}).click();expect(await page.locator('.uw-document-ink').count()).toBe(1);await page.getByRole('button',{name:'重做',exact:true}).click();
  await page.getByRole('textbox',{name:'发给 Codex 的文件说明',exact:true}).fill('原会话的说明');
  expect(await page.locator('.uw-document-ink').count()).toBe(2);
  const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'移动窗口',exact:true}).press('Enter')]);
  await popup.getByRole('textbox',{name:'发给 Codex 的文件说明',exact:true}).waitFor();expect(await popup.getByRole('textbox',{name:'发给 Codex 的文件说明',exact:true}).inputValue()).toBe('原会话的说明');
  expect(await popup.title()).toBe(doc.name);
  expect(await popup.locator('.tool-window-header').count()).toBe(0);
  expect(await popup.locator('.tool-window-body').evaluate(body=>body.getBoundingClientRect().top)).toBe(0);
  await page.getByRole('textbox',{name:'背景搜索',exact:true}).fill('主界面仍可操作');
  await page.getByRole('button',{name:'切换会话',exact:true}).click();expect(await page.getByLabel('所选会话').textContent()).toBe('B');await page.getByRole('button',{name:'切换应用',exact:true}).click();
  await page.getByRole('button',{name:'打开原文件',exact:true}).click();
  await popup.getByRole('button',{name:'撤销',exact:true}).click();expect(await popup.locator('.uw-document-ink').count()).toBe(1);await popup.getByRole('button',{name:'重做',exact:true}).click();await stroke(popup,.25);
  expect(await popup.locator('.uw-document-ink').count()).toBe(3);
  await popup.getByRole('button',{name:'返回网页',exact:true}).click();await page.locator('.uw-document-page').waitFor();
  expect(await page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true}).count()).toBe(1);
  expect(await page.getByRole('button',{name:'移动窗口',exact:true}).isVisible()).toBe(true);
  expect(posts.filter(item=>item.path.endsWith('/save')||item.path.endsWith('/send'))).toHaveLength(0);expect(await readFile(path)).toEqual(await readFile(source));
  if(engine==='chrome')await page.screenshot({path:'.local/floating-window-qa/document-desktop.png'});
  const [saved]=await Promise.all([hostSave(page),page.getByRole('button',{name:/^(仅保存|保存并更新主机上的原文件|保存到 Magic Space)$/}).click()]);
  expect(saved.ok()).toBe(true);
  const original=await documents.get(threadA,doc.id);
  expect(original.revision).toBe(1);expect(original.ink?.objects).toHaveLength(3);
  await page.getByRole('button',{name:'发给 Codex',exact:true}).click();await expect.poll(()=>sent.length).toBe(1);expect(sent[0].threadId).toBe(threadA);
  expect(posts.filter(item=>/\/sessions$/.test(item.path))).toHaveLength(0);
 }finally{await context.close();}
},40000);

it('opens an external source session even while only another session host is mounted',async()=>{
 const {context,page}=await fixture();
 try{
  await page.getByRole('button',{name:'关闭文件编辑器',exact:true}).click();await page.getByRole('button',{name:'切换会话',exact:true}).click();
  await page.getByRole('button',{name:'打开原文件',exact:true}).click();await page.getByRole('navigation',{name:'文档工具',exact:true}).waitFor();
  await page.getByRole('textbox',{name:'发给 Codex 的文件说明',exact:true}).fill('外部来源保持原目标');await page.getByRole('button',{name:'发给 Codex',exact:true}).click();await expect.poll(()=>sent.length).toBe(1);expect(sent[0].threadId).toBe(threadA);expect(await page.getByLabel('所选会话').textContent()).toBe('B');
 }finally{await context.close();}
},20000);

it.each(['chrome','webkit'])('closes the Magic Space list while keeping its detached file editable (%s)',async engine=>{
 const {context,page,doc}=await fixture(engine);
 try{
  await page.getByRole('button',{name:'关闭文件编辑器',exact:true}).click();
  await page.getByRole('button',{name:'将原文件加入空间',exact:true}).click();
  const list=page.getByRole('dialog',{name:'Magic Space · 会话 A',exact:true});
  await list.getByRole('button',{name:`在 Magic Space 阅读并标注 ${doc.name}`,exact:true}).click();
  const editor=page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true});
  const tab=page.getByRole('tab',{name:doc.name,exact:true});
  const back=page.getByRole('tab',{name:'‹ 返回会话',exact:true});
  await editor.getByRole('textbox',{name:'发给 Codex 的文件说明',exact:true}).fill('阅读草稿');
  const tabBox=(await tab.boundingBox())!,backBox=(await back.boundingBox())!;
  expect(tabBox.y).toBeCloseTo(backBox.y,0);
  expect(await editor.locator('.tool-window-header').count()).toBe(0);
  await back.click();
  expect(await list.isVisible()).toBe(false);expect(await editor.isVisible()).toBe(false);
  await tab.click();
  expect(await editor.getByRole('textbox',{name:'发给 Codex 的文件说明',exact:true}).inputValue()).toBe('阅读草稿');
  const features=page.evaluate(()=>new Promise<string|undefined>(resolve=>{
   const open=window.open.bind(window);
   window.open=(...args)=>{resolve(args[2]);window.open=open;return open(...args);};
  }));
  const [popup]=await Promise.all([page.waitForEvent('popup'),(async()=>{
   await page.mouse.move(tabBox.x+20,tabBox.y+12);await page.mouse.down();
   await page.mouse.move(tabBox.x+68,tabBox.y+38,{steps:4});await page.mouse.up();
  })()]);
  const options=new URLSearchParams((await features)?.replaceAll(',','&'));
  expect(Number(options.get('width'))).toBeGreaterThan(0);
  expect(Number(options.get('width'))).toBeLessThan(await page.evaluate(()=>screen.availWidth));
  expect(options.has('left')&&options.has('top')).toBe(true);
  const draft=popup.getByRole('textbox',{name:'发给 Codex 的文件说明',exact:true});
  await draft.fill('保留在独立窗口的草稿');
  expect(await page.getByText('已在独立窗口打开',{exact:true}).count()).toBe(0);
  expect(await page.getByRole('button',{name:/^返回网页内/}).count()).toBe(0);
  await page.getByRole('button',{name:'将原文件加入空间',exact:true}).click();
  const close=list.getByRole('button',{name:'关闭 Magic Space',exact:true});
  const width=await close.evaluate(button=>button.clientWidth);
  await close.click({position:{x:width-4,y:6}});
  await list.waitFor({state:'detached'});
  expect(await draft.inputValue()).toBe('保留在独立窗口的草稿');
  await draft.fill('仍可编辑');
  expect(await draft.inputValue()).toBe('仍可编辑');
 }finally{await context.close();}
},25000);

it('keeps unsubmitted comment and text-object drafts when the display window closes',async()=>{
 const {context,page}=await fixture();
 try{
  await page.getByRole('button',{name:'高亮',exact:true}).click();await stroke(page,.16,.2);
  await page.getByRole('button',{name:/^添加批注/}).click();await page.getByRole('textbox',{name:'批注意见',exact:true}).fill('尚未完成的评论');
  const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'移动窗口',exact:true}).press('Enter')]);await popup.getByRole('textbox',{name:'批注意见',exact:true}).waitFor();await popup.close();
  await page.getByRole('textbox',{name:'批注意见',exact:true}).waitFor();expect(await page.getByRole('textbox',{name:'批注意见',exact:true}).inputValue()).toBe('尚未完成的评论');await page.getByRole('button',{name:'完成批注',exact:true}).click();
  await page.getByRole('button',{name:'文字',exact:true}).click();const r=(await page.locator('.uw-document-page').boundingBox())!;await page.mouse.click(r.x+r.width*.3,r.y+r.height*.25);
  await page.getByRole('textbox',{name:'批注文字内容',exact:true}).fill('未确认文字对象');
  const [second]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'移动窗口',exact:true}).press('Enter')]);await second.getByRole('textbox',{name:'批注文字内容',exact:true}).waitFor();await second.getByRole('button',{name:'返回网页',exact:true}).click();
  expect(await page.getByRole('textbox',{name:'批注文字内容',exact:true}).inputValue()).toBe('未确认文字对象');expect(posts.filter(item=>item.path.endsWith('/save')||item.path.endsWith('/send'))).toHaveLength(0);
 }finally{await context.close();}
},30000);

it('preserves unknown send receipts and never replays a send during window operations',async()=>{
 const {context,page}=await fixture();
 try{
  await page.route('**/documents/*/send',async route=>{await route.fetch();await route.abort();});
  await page.getByRole('textbox',{name:'发给 Codex 的文件说明',exact:true}).fill('回执丢失模拟');await page.getByRole('button',{name:'发给 Codex',exact:true}).click();await page.getByRole('button',{name:'刷新发送状态',exact:true}).waitFor();
  const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'移动窗口',exact:true}).press('Enter')]);await popup.getByRole('button',{name:'刷新发送状态',exact:true}).waitFor();await popup.close();
  await page.getByRole('button',{name:'刷新发送状态',exact:true}).waitFor();expect(sent).toHaveLength(1);expect(posts.filter(item=>item.path.endsWith('/send'))).toHaveLength(1);
 }finally{await context.close();}
},25000);

it('loads an updated source only after an explicit decision and retains the old draft until then',async()=>{
 const {context,page,doc,path}=await fixture();
 try{
  await page.getByRole('button',{name:'自由画笔',exact:true}).click();await stroke(page);
  const originalImage=await page.locator('.uw-document-page>img').first().getAttribute('src');
  execFileSync(resolve('.local/pdf-editor-venv/bin/python'),['-c','import pymupdf,sys\nd=pymupdf.open();p=d.new_page(width=600,height=800);p.insert_text((40,60),"New source content");d.save(sys.argv[1])',path]);
  await documents.open(threadA,path);const updates=await documents.list(threadA);
  await page.evaluate(({threadId,items})=>window.dispatchEvent(new CustomEvent('butler-magic-space-changed',{detail:{threadId,items}})),{threadId:threadA,items:updates.items});
  await page.getByRole('button',{name:'查看新版',exact:true}).waitFor();expect(await page.locator('.uw-document-ink').count()).toBe(1);
  await page.getByRole('button',{name:'查看新版',exact:true}).click();await page.getByRole('button',{name:'继续编辑',exact:true}).click();expect(await page.locator('.uw-document-ink').count()).toBe(1);
  await page.getByRole('button',{name:'查看新版',exact:true}).click();await page.getByRole('button',{name:'放弃未保存修改并查看新版',exact:true}).click();
  await expect.poll(()=>page.locator('.uw-document-page>img').first().getAttribute('src')).not.toBe(originalImage);
  expect((await documents.get(threadA,doc.id)).revision).toBe(0);expect(posts.filter(item=>item.path.endsWith('/save'))).toHaveLength(0);
 }finally{await context.close();}
},25000);

it('keeps a draft visible but prevents new sends when its source session is archived',async()=>{
 const {context,page}=await fixture();
 try{
  await page.getByRole('button',{name:'自由画笔',exact:true}).click();await stroke(page);archived=true;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.getByText('来源会话已归档，当前草稿保留。',{exact:true}).waitFor();expect(await page.getByRole('button',{name:/^(仅保存|保存并更新主机上的原文件|保存到 Magic Space)$/}).isDisabled()).toBe(true);expect(await page.getByRole('button',{name:'发给 Codex',exact:true}).isDisabled()).toBe(true);expect(await page.locator('.uw-document-ink').count()).toBe(1);expect(sent).toHaveLength(0);
 }finally{archived=false;await context.close();}
},20000);

it('keeps an in-flight save bound to its original file and disables detaching until it completes',async()=>{
 const {context,page,doc}=await fixture();
 try{
  await page.getByRole('button',{name:'自由画笔',exact:true}).click();await stroke(page);holdSave=true;await page.getByRole('button',{name:/^(仅保存|保存并更新主机上的原文件|保存到 Magic Space)$/}).click();
  await expect.poll(()=>!!releaseSave).toBe(true);await page.getByRole('button',{name:'移动窗口',exact:true}).press('Enter');expect(context.pages()).toHaveLength(1);
  // Simulate navigation by the host while the file occupies the viewport.
  await page.getByRole('button',{name:'切换会话',exact:true}).dispatchEvent('click');
  const saved=hostSave(page);releaseSave!();releaseSave=null;
  expect((await saved).ok()).toBe(true);
  expect((await documents.get(threadA,doc.id)).revision).toBe(1);expect(posts.find(item=>item.path.endsWith('/save'))?.threadId).toBe(threadA);
 }finally{releaseSave?.();releaseSave=null;holdSave=false;await context.close();}
},25000);

it('imports a preview into its original Magic Space after the main session changes',async()=>{const {context,page,doc}=await fixture();try{await page.getByRole('button',{name:'关闭文件编辑器',exact:true}).click();await page.getByRole('button',{name:'切换会话',exact:true}).click();await page.getByRole('button',{name:'将原文件加入空间',exact:true}).click();await page.getByRole('dialog',{name:'Magic Space · 会话 A',exact:true}).getByRole('button',{name:`在 Magic Space 阅读并标注 ${doc.name}`,exact:true}).waitFor();const writes=posts.filter(post=>post.path.endsWith('/membership'));expect(writes).toHaveLength(1);expect(writes[0].threadId).toBe(threadA);expect(await page.getByLabel('所选会话').textContent()).toBe('B');}finally{await context.close();}},20000);
it('keeps inline-only content modes out of detached windows and leaves recovery available',async()=>{const {context,page}=await fixture();try{const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'移动窗口',exact:true}).press('Enter')]);await popup.getByRole('button',{name:'编辑文字',exact:true}).waitFor();expect(await popup.getByRole('button',{name:'编辑文字',exact:true}).isDisabled()).toBe(true);expect(await popup.getByRole('button',{name:'返回网页',exact:true}).isEnabled()).toBe(true);await popup.getByRole('button',{name:'返回网页',exact:true}).click();expect(await page.getByRole('button',{name:'编辑文字',exact:true}).isEnabled()).toBe(true);}finally{await context.close();}},15000);

it.each(['chrome','webkit'])('renders embedded Chinese glyphs identically when a PDF is redrawn in another window (%s)',async engine=>{
 const file=join(home,'glyphs-'+engine+'.pdf');
 execFileSync(resolve('.local/pdf-editor-venv/bin/python'),['-c',[
  'import pymupdf, sys','d=pymupdf.open()','p=d.new_page(width=600,height=400)',
  'p.insert_font(fontname="Embedded",fontbuffer=pymupdf.Font("cjk").buffer)',
  'p.insert_text((30,110),"个人云电脑 中文批注",fontname="Embedded",fontsize=42)',
  'd.subset_fonts()','d.save(sys.argv[1],deflate=True)',
 ].join('\n'),file]);
 const {context,page}=await fixture(engine,file);
 async function pixels(view:Page){
  const canvas=view.getByRole('button',{name:'切回预览',exact:true});
  await canvas.waitFor({timeout:15000});
  return view.locator('canvas[aria-label="第 1 页原 PDF"]').evaluate(async (element:HTMLCanvasElement)=>{
   const rgba=element.getContext('2d')!.getImageData(0,0,element.width,element.height).data;
   if(!rgba.some((v,i)=>i%4===0&&v<100&&rgba[i+3]>200))throw Error('missing page content');
   return {width:element.width,height:element.height,hash:[...new Uint8Array(await crypto.subtle.digest('SHA-256',rgba.buffer))].join('.')};
  });
 }
 try{
  const original=await pixels(page);
  const [child]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'移动窗口',exact:true}).press('Enter')]);
  await child.getByRole('button',{name:'切回预览',exact:true}).click();
  await child.getByRole('button',{name:'加载高清页',exact:true}).click();
  expect(await pixels(child)).toEqual(original);
  await child.getByRole('button',{name:'返回网页',exact:true}).click();
  await expect.poll(()=>pixels(page),{timeout:10000}).toEqual(original);
 }finally{await context.close();}
},55000);

it.each(['chrome','webkit'])('drags the Magic Space panel out at the window edge and returns its original session (%s)',async engine=>{
 const {context,page,doc}=await fixture(engine);
 try{
  await page.getByRole('button',{name:'关闭文件编辑器',exact:true}).click();
  await page.getByRole('button',{name:'将原文件加入空间',exact:true}).click();
  const label='Magic Space · 会话 A',file='在 Magic Space 阅读并标注 '+doc.name;
  const list=page.getByRole('dialog',{name:label,exact:true});
  await list.getByRole('button',{name:file,exact:true}).waitFor();
  const handle=list.getByRole('button',{name:'移动窗口',exact:true});
  const rect=(await handle.boundingBox())!;
  const [popup]=await Promise.all([page.waitForEvent('popup',{timeout:4000}),(async()=>{
   await page.mouse.move(rect.x+24,rect.y+rect.height/2);await page.mouse.down();
   await page.mouse.move(1,240,{steps:10});await page.mouse.up();
  })()]);
  await popup.getByRole('button',{name:file,exact:true}).waitFor();
  expect(await list.count()).toBe(0);
  await page.getByRole('button',{name:'切换会话'}).click();
  await popup.getByRole('button',{name:'返回网页',exact:true}).click();
  await list.getByRole('button',{name:file,exact:true}).waitFor();
  expect(await list.count()).toBe(1);
  await expect.poll(()=>popup.isClosed()).toBe(true);
 }finally{await context.close();}
},20000);
