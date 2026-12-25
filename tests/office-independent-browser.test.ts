import {beforeAll,afterAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import express from 'express';
import {chromium,type Browser} from 'playwright-core';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
import {OFFICE_WORKSPACE_ID} from '../src/shared/office-workspace';
import type {SessionDetail} from '../src/shared/types';
import {fixturePython} from './helpers/python';

const target='11111111-1111-4111-8111-111111111111',targetB='22222222-2222-4222-8222-222222222222',appId='55555555-5555-4555-8555-555555555555';
let home:string,origin:string,sourceWord:string,sourceExcel:string,server:ViteDevServer,browser:Browser,documents:UwDocuments,office:UwDocuments,available=false;
const sends:{target:string;request:{requestId:string;text:string}}[]=[],sourceChecks:string[]=[],posts:{path:string;body:unknown}[]=[];
beforeAll(async()=>{
 home=await realpath(await mkdtemp(join(tmpdir(),'office-independent-')));await mkdir(join(home,'files'));
 sourceWord=join(home,'files','独立文档.docx');sourceExcel=join(home,'files','独立表格.xlsx');
 execFileSync(fixturePython,['-c','from docx import Document\nfrom openpyxl import Workbook\nimport sys\nd=Document();d.add_paragraph("Independent original");d.save(sys.argv[1]);w=Workbook();w.active.title="数据";w.active["A1"]="原值";w.active["B1"]="=1+2";w.active.print_area="A1:D10";w.save(sys.argv[2])',sourceWord,sourceExcel]);
 documents=new UwDocuments({directory:join(home,'session-documents'),python:resolve('.local/pdf-editor-venv/bin/python'),assertThread:async id=>{sourceChecks.push(id);throw Object.assign(Error('不存在会话'),{status:404});}});office=documents.createOfficeStore();
 const app=express();app.use(express.json());app.use((req,_res,next)=>{if(req.method==='POST')posts.push({path:req.path,body:req.body});next();});
 app.get('/api/host/capabilities',(_req,res)=>res.json({observedAt:'',features:[{id:'documents',state:'available',detail:'fixture'},{id:'office-collaboration-v3',state:'available',detail:'fixture'}]}));
 app.get('/api/workspace/directory',(_req,res)=>res.json({projects:available?[{id:target,name:'辅助项目',roots:[],nativeProjectId:null}]:[],sessions:available?[{id:appId,projectId:target,nativeThreadId:target,title:'辅助会话 A',cwd:home,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'',summary:null}]:[],observedAt:'',sync:{available,note:''}}));
 app.use('/api/uw',uwDocumentRoutes({documents,officeDocuments:office,readSession:async id=>{if(!available||![target,targetB].includes(id))throw Object.assign(Error('会话不可访问'),{status:403});return {session:{id,provider:'codex',archived:false},items:[]} as unknown as SessionDetail;},send:async(id,request)=>{sends.push({target:id,request});return {id:'delivery-'+request.requestId,requestId:request.requestId,threadId:id,text:request.text,status:'queued',queueId:'queue',turnId:null,createdAt:'',updatedAt:'',error:null};}}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??500).json({error:error.message}));
 server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent',plugins:[{name:'independent-office-api',configureServer(vite){vite.middlewares.use(app);}}]});await server.listen();origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();await office?.close();await documents?.close();if(home)await rm(home,{recursive:true,force:true});});
async function fixture(){available=false;sourceChecks.length=0;posts.length=0;sends.length=0;const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(40000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(origin+'/tests/fixtures/excel-workspace.html');return {context,page,errors};}

it('opens and saves Word without an existing conversation, then reopens it from recent documents',async()=>{
 const {context,page,errors}=await fixture();const original=await readFile(sourceWord);
 try{
  await page.getByRole('button',{name:'打开Word 文档',exact:true}).click();const launcher=page.getByRole('main',{name:'Word 文档开始页',exact:true});await launcher.waitFor();expect(await launcher.getByRole('combobox').count()).toBe(0);
  await launcher.locator('input[type=file]').setInputFiles(sourceWord);const surface=page.frameLocator('iframe[title="Word 可视化编辑"]');await surface.getByText('Independent original',{exact:true}).waitFor({timeout:45000});
  await surface.getByText('Independent original',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.insertText(' 无会话编辑');
  await page.getByRole('button',{name:'关闭 独立文档.docx',exact:true}).click();await page.getByRole('button',{name:'保存并退出',exact:true}).click();await page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true}).waitFor({state:'detached',timeout:30000});
  await launcher.getByRole('button',{name:'刷新最近文档',exact:true}).click();await launcher.getByRole('button').filter({hasText:'独立文档.docx'}).click();await surface.getByText('Independent original 无会话编辑',{exact:true}).waitFor();
  expect(sourceChecks).toEqual([]);expect(sends).toEqual([]);expect(posts.filter(post=>/\/native$/.test(post.path)).every(post=>post.path.includes(OFFICE_WORKSPACE_ID))).toBe(true);expect(await readFile(sourceWord)).toEqual(original);expect(errors).toEqual([]);
 }finally{await context.close();}
},80000);

for(const application of ['word','excel'] as const)it(`creates a blank ${application} file, edits, saves, and reopens it from recent documents`,async()=>{
 const {context,page,errors}=await fixture(),word=application==='word',title=word?'Word 文档':'Excel 表格',name=word?'空白文档.docx':'空白表格.xlsx',text=word?'新建 Word 保存验证':'新建 Excel 保存验证';
 try{
  await page.getByRole('button',{name:'打开'+title,exact:true}).click();const launcher=page.getByRole('main',{name:title+'开始页',exact:true});
  await launcher.getByRole('button',{name:'新建空白文件',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true}),surface=page.frameLocator('iframe[title="Word 可视化编辑"]');
  if(word){await surface.locator('.docx-paragraph-fragment').first().click({position:{x:5,y:8},timeout:45000});await page.keyboard.insertText(text);await surface.getByText(text,{exact:true}).waitFor();}
  else await page.getByRole('textbox',{name:'Sheet1 A1',exact:true}).fill(text);
  const doc=(await office.list(OFFICE_WORKSPACE_ID)).items.find(file=>file.name===name)!;expect(doc.originalKind).toBe(word?'docx':'xlsx');
  await page.getByRole('button',{name:'关闭 '+name,exact:true}).click();await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await dialog.waitFor({state:'detached',timeout:30000});expect((await office.get(OFFICE_WORKSPACE_ID,doc.id)).revision).toBe(1);
  await launcher.getByRole('button',{name:'刷新最近文档',exact:true}).click();await launcher.getByRole('button').filter({hasText:name}).click();
  if(word)await surface.getByText(text,{exact:true}).waitFor();else await expect.poll(()=>page.getByRole('textbox',{name:'Sheet1 A1',exact:true}).inputValue()).toBe(text);
  const file=await office.downloadNative(OFFICE_WORKSPACE_ID,doc.id),path=join(home,'saved-'+name);await writeFile(path,file.bytes);
  const saved=execFileSync(fixturePython,['-c',word?'from docx import Document\nimport sys\nprint("\\n".join(p.text for p in Document(sys.argv[1]).paragraphs))':'from openpyxl import load_workbook\nimport sys\nprint(load_workbook(sys.argv[1]).active["A1"].value)',path],{encoding:'utf8'});expect(saved).toContain(text);
  await page.getByRole('button',{name:'关闭 '+name,exact:true}).click();await launcher.getByRole('button',{name:'新建空白文件',exact:true}).click();
  await page.getByRole('tab',{name:word?'空白文档 (2).docx':'空白表格 (2).xlsx',exact:true}).waitFor();
  const all=(await office.list(OFFICE_WORKSPACE_ID)).items.filter(file=>file.originalKind===(word?'docx':'xlsx'));expect(new Set(all.map(file=>file.id)).size).toBeGreaterThanOrEqual(2);
  expect(sourceChecks).toEqual([]);expect(sends).toEqual([]);expect(errors).toEqual([]);
  await mkdir('.local/office-top-tabs-verification',{recursive:true});await page.screenshot({path:`.local/office-top-tabs-verification/blank-${application}.png`});
 }finally{await context.close();}
},80000);

it('opens Excel independently and only binds the explicit assistance request to a later-selected session',async()=>{
 const {context,page,errors}=await fixture();
 try{
  await page.getByRole('button',{name:'打开Excel 表格',exact:true}).click();const launcher=page.getByRole('main',{name:'Excel 表格开始页',exact:true});await launcher.locator('input[type=file]').setInputFiles(sourceExcel);
  const editor=page.getByRole('region',{name:'Excel 表格编辑器',exact:true});await editor.getByRole('textbox',{name:'数据 A1',exact:true}).fill('独立修改');await editor.getByRole('button',{name:'会话辅助',exact:true}).click();const assistant=page.getByRole('complementary',{name:'会话辅助',exact:true});await assistant.getByText('暂无可用辅助会话，可以继续独立编辑文件。',{exact:true}).waitFor();
  const workbook=(await office.list(OFFICE_WORKSPACE_ID)).items.find(file=>file.name==='独立表格.xlsx')!;
  await editor.getByRole('button',{name:'保存 Excel',exact:true}).click();await expect.poll(async()=>(await office.get(OFFICE_WORKSPACE_ID,workbook.id)).revision,{timeout:30000}).toBe(1);await expect.poll(()=>editor.getByRole('textbox',{name:'数据 A1',exact:true}).inputValue()).toBe('独立修改');
  available=true;await assistant.getByRole('button',{name:'刷新会话',exact:true}).click();await assistant.getByRole('option',{name:'辅助会话 A',exact:true}).waitFor({state:'attached'});expect(await assistant.getByRole('combobox',{name:'辅助会话',exact:true}).inputValue()).toBe('');
  await assistant.getByRole('combobox',{name:'辅助会话',exact:true}).selectOption(target);await assistant.getByRole('textbox',{name:'辅助要求',exact:true}).fill('请分析这个表格');expect(sends).toHaveLength(0);
  await assistant.getByRole('button',{name:'发送辅助请求',exact:true}).click();await assistant.getByText('文件与要求已发送到所选会话，文件保存位置保持不变。',{exact:true}).waitFor();expect(sends).toHaveLength(1);expect(sends[0].target).toBe(target);expect(sends[0].request.text).toContain('请分析这个表格');expect(sends[0].request.text).toContain('office-documents');
  await editor.getByRole('textbox',{name:'数据 A1',exact:true}).fill('辅助后继续修改');await editor.getByRole('button',{name:'保存 Excel',exact:true}).click();await expect.poll(async()=>(await office.get(OFFICE_WORKSPACE_ID,workbook.id)).revision,{timeout:30000}).toBe(2);
  const saves=posts.filter(post=>post.path.endsWith('/content'));expect(saves.every(post=>post.path.includes(OFFICE_WORKSPACE_ID))).toBe(true);expect(sourceChecks).toEqual([]);expect(errors).toEqual([]);
  await expect.poll(()=>editor.getByRole('textbox',{name:'数据 A1',exact:true}).inputValue()).toBe('辅助后继续修改');
  await mkdir('.local/office-independent-verification',{recursive:true});await page.screenshot({path:'.local/office-independent-verification/assistant-desktop.png'});await page.setViewportSize({width:390,height:850});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'.local/office-independent-verification/assistant-mobile.png'});
 }finally{await context.close();}
},80000);

it('validates the assistance destination and freezes a send ID to its original destination',async()=>{
 available=true;sends.length=0;const doc=await office.open(OFFICE_WORKSPACE_ID,sourceExcel),base=`${origin}/api/uw/codex/sessions/${OFFICE_WORKSPACE_ID}/documents/${doc.id}`,requestId=crypto.randomUUID();await office.history(OFFICE_WORKSPACE_ID,doc.id);
 const post=(body:unknown)=>fetch(base+'/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 expect((await post({requestId,revision:doc.revision,note:'缺少目标'})).status).toBe(400);
 expect((await post({requestId,revision:doc.revision,targetThreadId:'33333333-3333-4333-8333-333333333333',note:'拒绝'})).status).toBe(403);expect(sends).toHaveLength(0);
 const body={requestId,revision:doc.revision,targetThreadId:target,note:'允许'};expect((await post(body)).status).toBe(202);expect((await post({...body,targetThreadId:targetB})).status).toBe(409);expect(sends).toHaveLength(1);
 const resultPath=/结果路径：([^\n]+)/.exec(sends[0].request.text)![1].trim();
 execFileSync(fixturePython,['-c','from openpyxl import load_workbook\nimport sys\nw=load_workbook(sys.argv[1]);w.active["A1"]="辅助结果";w.save(sys.argv[2])',sourceExcel,resultPath]);
 await office.refresh(OFFICE_WORKSPACE_ID);const latest=(await office.list(OFFICE_WORKSPACE_ID)).items.find(file=>file.sourceKey===doc.sourceKey)!;expect(latest.revision).toBeGreaterThan(doc.revision);expect((await office.content(OFFICE_WORKSPACE_ID,latest.id,latest.revision)).sections[0].blocks.find(block=>block.address==='A1')?.text).toBe('辅助结果');
 const sessionRead=await fetch(`${origin}/api/uw/codex/sessions/${target}/documents/${doc.id}`);expect(sessionRead.status).toBe(404);
 available=false;expect((await fetch(base)).status).toBe(200);await expect(office.get(target,doc.id)).rejects.toMatchObject({status:404});
},45000);

it('applies live AI Excel values and styles to the selected range, preserves concurrent input, and keeps analysis read-only',async()=>{
 const {context,page,errors}=await fixture();
 try{
  available=true;await page.getByRole('button',{name:'打开Excel 表格',exact:true}).click();await page.getByRole('main',{name:'Excel 表格开始页',exact:true}).locator('input[type=file]').setInputFiles({name:'实时范围.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:await readFile(sourceExcel)});
  const editor=page.getByRole('region',{name:'Excel 表格编辑器',exact:true});await editor.getByRole('textbox',{name:'AI 单元格范围',exact:true}).fill('A1:B1');await editor.getByRole('button',{name:'会话辅助',exact:true}).click();const assistant=page.getByRole('complementary',{name:'会话辅助',exact:true});await assistant.getByRole('combobox',{name:'辅助会话',exact:true}).selectOption(target);await assistant.getByRole('button',{name:'边写边改',exact:true}).click();const panel=assistant.getByRole('region',{name:'Excel 修改建议',exact:true});
  await panel.getByRole('textbox',{name:'修改要求',exact:true}).fill('选中区域标红并计算');let count=sends.length;await panel.getByRole('button',{name:'发送修改建议',exact:true}).click();await expect.poll(()=>sends.length).toBe(count+1);
  const request=sends[count].request,snapshot=JSON.parse(await readFile(/\[snapshot.json\]\(<([^>]+)>\)/.exec(request.text)![1],'utf8'));expect(snapshot.sheet.range).toBe('A1:B1');await editor.getByRole('textbox',{name:'数据 C1',exact:true}).fill('同时输入保留');
  const result={id:'range-change',type:'cells',snapshotId:snapshot.sheet.id,title:'区域计算与红字',changes:snapshot.sheet.cells.map((c:any)=>({cellId:c.id,before:c.value,after:{...c.value,text:c.address==='A1'?'AI 修改':'=6*7',valueType:c.address==='A1'?'string':'formula',style:{...c.value.style,fontColor:'FF0000'}}}))};
  await writeFile(/结果路径：([^\n]+)/.exec(request.text)![1],JSON.stringify({suggestions:[result]}));await panel.getByText('已修改，可在 Excel 中撤销',{exact:true}).waitFor();expect(await editor.getByRole('textbox',{name:'数据 A1',exact:true}).inputValue()).toBe('AI 修改');expect(await editor.getByRole('textbox',{name:'数据 B1',exact:true}).inputValue()).toBe('=6*7');expect(await editor.getByRole('textbox',{name:'数据 C1',exact:true}).inputValue()).toBe('同时输入保留');
  await panel.getByRole('button',{name:'撤销最近一次 AI 修改',exact:true}).click();expect(await editor.getByRole('textbox',{name:'数据 A1',exact:true}).inputValue()).toBe('原值');expect(await editor.getByRole('textbox',{name:'数据 C1',exact:true}).inputValue()).toBe('同时输入保留');
  await assistant.getByRole('combobox',{name:'AI 处理方式',exact:true}).selectOption('analyze');await panel.getByRole('textbox',{name:'修改要求',exact:true}).fill('解释公式');count=sends.length;await panel.getByRole('button',{name:'发送修改建议',exact:true}).click();await expect.poll(()=>sends.length).toBe(count+1);const analysis=sends[count].request;await writeFile(/结果路径：([^\n]+)/.exec(analysis.text)![1],JSON.stringify({suggestions:[{id:'explain',type:'analysis',title:'公式解释',text:'B1 使用加法公式。'}]}));await panel.getByText('B1 使用加法公式。',{exact:true}).waitFor();expect(await editor.getByRole('textbox',{name:'数据 A1',exact:true}).inputValue()).toBe('原值');expect(await panel.getByRole('button',{name:'应用修改',exact:true}).count()).toBe(0);expect(errors).toEqual([]);
  await mkdir('.local/application-six-verification',{recursive:true});await page.screenshot({path:'.local/application-six-verification/excel-live.png'});
 }finally{await context.close();}
},70000);

it('creates an AI copy containing unsaved Excel input while leaving the current file and revision unchanged',async()=>{
 const {context,page,errors}=await fixture();
 try{
  available=true;await page.getByRole('button',{name:'打开Excel 表格',exact:true}).click();await page.getByRole('main',{name:'Excel 表格开始页',exact:true}).locator('input[type=file]').setInputFiles({name:'AI复制.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:await readFile(sourceExcel)});
  const editor=page.getByRole('region',{name:'Excel 表格编辑器',exact:true});await editor.getByRole('textbox',{name:'数据 A1',exact:true}).fill('副本中的未保存内容');const original=(await office.list(OFFICE_WORKSPACE_ID)).items.find(d=>d.name==='AI复制.xlsx')!,before=(await office.downloadNative(OFFICE_WORKSPACE_ID,original.id,original.revision)).bytes;
  await editor.getByRole('button',{name:'会话辅助',exact:true}).click();const assistant=page.getByRole('complementary',{name:'会话辅助',exact:true});await assistant.getByRole('combobox',{name:'辅助会话',exact:true}).selectOption(target);await assistant.getByRole('button',{name:'边写边改',exact:true}).click();await assistant.getByRole('combobox',{name:'AI 处理方式',exact:true}).selectOption('copy');await assistant.getByRole('textbox',{name:'副本修改要求',exact:true}).fill('润色这个副本');await assistant.getByRole('button',{name:'生成副本并发送',exact:true}).click();await assistant.getByText('已生成副本并发送。AI 结果将保存到此副本。',{exact:true}).waitFor({timeout:30000});
  const copy=(await office.list(OFFICE_WORKSPACE_ID)).items.find(d=>d.name.includes('-AI副本-'))!;expect(copy.id).not.toBe(original.id);expect((await office.content(OFFICE_WORKSPACE_ID,copy.id,copy.revision)).sections[0].blocks.find(c=>c.address==='A1')?.text).toBe('副本中的未保存内容');expect((await office.get(OFFICE_WORKSPACE_ID,original.id)).revision).toBe(original.revision);expect((await office.downloadNative(OFFICE_WORKSPACE_ID,original.id,original.revision)).bytes).toEqual(before);expect(sends).toHaveLength(1);expect(errors).toEqual([]);
 }finally{await context.close();}
},65000);

it('recovers an Excel draft after reload and opens PDF and scripts independently of conversations',async()=>{
 const {context,page,errors}=await fixture();
 try{
  await page.getByRole('button',{name:'打开Excel 表格',exact:true}).click();const launcher=page.getByRole('main',{name:'Excel 表格开始页',exact:true});await launcher.locator('input[type=file]').setInputFiles({name:'恢复.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:await readFile(sourceExcel)});await page.getByRole('textbox',{name:'数据 A1',exact:true}).fill('刷新恢复单元格');await page.getByText('本机草稿已保存',{exact:true}).waitFor();await page.reload();await page.getByRole('button',{name:'打开Excel 表格',exact:true}).click();await launcher.getByRole('button').filter({hasText:'恢复.xlsx'}).first().click();await page.getByRole('button',{name:'恢复草稿',exact:true}).click();expect(await page.getByRole('textbox',{name:'数据 A1',exact:true}).inputValue()).toBe('刷新恢复单元格');
  await page.getByRole('button',{name:'关闭 恢复.xlsx',exact:true}).click();await page.getByRole('button',{name:'放弃修改并关闭',exact:true}).click();await page.getByRole('tab',{name:'工作区',exact:true}).click();await page.getByRole('button',{name:'打开PDF 阅读与批注',exact:true}).click();await page.getByRole('main',{name:'PDF 阅读与批注开始页',exact:true}).getByRole('button',{name:'打开设备文件',exact:true}).waitFor();await page.getByRole('tab',{name:'工作区',exact:true}).click();await page.getByRole('button',{name:'打开迷你脚本编辑器',exact:true}).click();await page.getByRole('main',{name:'迷你脚本编辑器开始页',exact:true}).getByRole('button',{name:'新建文本或脚本',exact:true}).waitFor();expect(sourceChecks).toEqual([]);expect(errors).toEqual([]);
 }finally{await context.close();}
},65000);


it('opens a real independent PDF and saves a new Python file without any conversation',async()=>{
 const {context,page,errors}=await fixture();
 try{
  const source=join(home,'independent-read.pdf');execFileSync(resolve('.local/pdf-editor-venv/bin/python'),['-c',"import pymupdf,sys\nd=pymupdf.open();p=d.new_page();p.insert_text((60,90),'Independent PDF');d.save(sys.argv[1])",source]);
  await page.getByRole('button',{name:'打开PDF 阅读与批注',exact:true}).click();await page.getByRole('main',{name:'PDF 阅读与批注开始页',exact:true}).locator('input[type=file]').setInputFiles(source);await page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true}).locator('.uw-document-page>img').waitFor();const pdf=(await office.list(OFFICE_WORKSPACE_ID)).items.find(d=>d.name==='independent-read.pdf')!;expect(pdf.kind).toBe('pdf');expect((await office.page(OFFICE_WORKSPACE_ID,pdf.id,1)).blocks.some(b=>b.text==='Independent PDF')).toBe(true);
  const pdfTab=page.getByRole('tab',{name:pdf.name,exact:true});
  expect(await pdfTab.getAttribute('aria-selected')).toBe('true');
  await page.getByRole('tab',{name:'工作区',exact:true}).click();
  expect(await pdfTab.getAttribute('aria-selected')).toBe('false');
  await page.getByRole('button',{name:'打开迷你脚本编辑器',exact:true}).click();await page.getByRole('main',{name:'迷你脚本编辑器开始页',exact:true}).getByRole('button',{name:'新建文本或脚本',exact:true}).click();const draft=page.getByRole('dialog',{name:'新建文本与脚本',exact:true});await draft.getByLabel('文件名',{exact:true}).fill('independent.py');await draft.locator('.cm-content').fill('print("independent")');await draft.getByRole('button',{name:'保存到文档空间',exact:true}).click();await draft.waitFor({state:'detached'});const script=(await office.list(OFFICE_WORKSPACE_ID)).items.find(d=>d.name==='independent.py')!;expect((await office.textContent(OFFICE_WORKSPACE_ID,script.id)).text).toBe('print("independent")');expect(sourceChecks).toEqual([]);expect(sends).toEqual([]);expect(errors).toEqual([]);
 }finally{await context.close();}
},50000);
