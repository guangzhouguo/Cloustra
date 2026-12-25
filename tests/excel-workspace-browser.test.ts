import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import express from 'express';
import {chromium,type Browser,type Page} from 'playwright-core';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {UwDocuments} from '../src/server/uw/documents';
import {SessionFileStore} from '../src/server/uw/session-files';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
import {fixturePython} from './helpers/python';

const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',appThread='55555555-5555-4555-8555-555555555555',appOther='66666666-6666-4666-8666-666666666666';
let home:string,project:string,origin:string,files:SessionFileStore,docs:UwDocuments,server:ViteDevServer,browser:Browser;
beforeAll(async()=>{
 home=await realpath(await mkdtemp(join(tmpdir(),'excel-workspace-')));project=join(home,'project');await mkdir(project);
 files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async id=>({sessionId:id,cwd:project,projectRoots:[project]})});
 docs=new UwDocuments({directory:join(home,'documents'),python:resolve('.local/pdf-editor-venv/bin/python'),sessionFiles:files});
 const app=express();app.use(express.json());app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:thread,name:'Office',roots:[],nativeProjectId:null}],sessions:[{id:appThread,projectId:thread,nativeThreadId:thread,title:'Excel 所属会话',cwd:project,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'',summary:null},{id:appOther,projectId:thread,nativeThreadId:other,title:'其他会话',cwd:project,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'',summary:null}],observedAt:'',sync:{available:true,note:''}}));app.use('/api/uw',uwDocumentRoutes({documents:docs}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??500).json({error:error.message}));
 server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent',plugins:[{name:'excel-workspace-api',configureServer(vite){vite.middlewares.use(app);}}]});await server.listen();origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();await docs?.close();files?.close();if(home)await rm(home,{recursive:true,force:true});});
async function openWorkbook(page:Page,name:string){
 const workspace=page.getByRole('tab',{name:'工作区',exact:true});if(await workspace.count())await workspace.click();
 if(!await page.getByRole('region',{name:'应用文件选择'}).isVisible()){
  await page.getByText('更多文件操作',{exact:true}).click();
  await page.getByRole('button',{name:'浏览会话文件',exact:true}).click();
  await page.getByRole('combobox',{name:'应用',exact:true}).selectOption('excel');
 }
 await page.getByRole('combobox',{name:'文件所属会话',exact:true}).selectOption(appThread);
 await page.locator('.application-center-files button').filter({hasText:name}).click();await page.getByRole('region',{name:'Excel 表格编辑器',exact:true}).getByRole('textbox',{name:'预算 B2',exact:true}).waitFor();
}
async function fixture(name:string){
 const source=join(project,name+'.xlsx');
 execFileSync(fixturePython,['-c','from openpyxl import Workbook\nfrom openpyxl.styles import Font\nimport sys\nw=Workbook();s=w.active;s.title="预算";s["A1"]="项目";s["B1"]="数量";s["B2"]=2;s["B2"].font=Font(bold=True,color="FF0000");s["B2"].number_format="0.00";s["C2"]="=B2*2";s.print_area="A1:D10";k=w.create_sheet("参考");k["A1"]="原有参考";k.print_area="A1:D10";w.save(sys.argv[1])',source]);
 const original=await readFile(source),doc=await docs.open(thread,source),context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors:string[]=[];
 page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(40000);page.on('pageerror',error=>errors.push(error.message));await page.goto(origin+'/tests/fixtures/excel-workspace.html');await openWorkbook(page,doc.name);
 return {source,original,doc,context,page,errors,editor:page.getByRole('region',{name:'Excel 表格编辑器',exact:true}),dialog:page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true})};
}

it('opens Excel from the application center as a tab and keeps workbook edits, selection and undo across views',async()=>{
 const {context,page,editor,dialog,doc,errors}=await fixture('表格标签');
 try{
  expect(await dialog.boundingBox()).toMatchObject({x:0,y:40,width:1440,height:960});expect(await page.locator('iframe[title="Word 可视化编辑"]').count()).toBe(0);
  await editor.getByRole('textbox',{name:'预算 B2',exact:true}).fill('5');expect(await editor.getByRole('textbox',{name:'单元格内容或公式',exact:true}).inputValue()).toBe('5');
  await editor.getByRole('textbox',{name:'预算 C2',exact:true}).click();await editor.getByRole('textbox',{name:'单元格内容或公式',exact:true}).fill('=SUM(B2,3)');
  await editor.getByRole('button',{name:'撤销',exact:true}).click();expect(await editor.getByRole('textbox',{name:'预算 C2',exact:true}).inputValue()).toBe('=B2*2');await editor.getByRole('button',{name:'重做',exact:true}).click();
  await editor.getByRole('tab',{name:'参考',exact:true}).click();await editor.getByRole('textbox',{name:'参考 A1',exact:true}).fill('新参考');await editor.getByRole('tab',{name:'预算',exact:true}).click();expect(await editor.getByRole('textbox',{name:'预算 B2',exact:true}).inputValue()).toBe('5');
  await page.getByRole('tab',{name:'工作区',exact:true}).click();await page.getByRole('combobox',{name:'文件所属会话',exact:true}).selectOption(appOther);await page.getByRole('tab',{name:doc.name,exact:false}).click();expect(await editor.getByRole('textbox',{name:'预算 C2',exact:true}).inputValue()).toBe('=SUM(B2,3)');
  await editor.getByRole('textbox',{name:'跳转到单元格',exact:true}).fill('XFD1048576');await editor.getByRole('button',{name:'跳转',exact:true}).click();await editor.getByRole('textbox',{name:'预算 XFD1048576',exact:true}).waitFor();expect(await editor.locator('.office-grid-row input').count()).toBeLessThan(220);
  await editor.getByRole('textbox',{name:'跳转到单元格',exact:true}).fill('A1');await editor.getByRole('button',{name:'跳转',exact:true}).click();
  await mkdir('.local/excel-verification',{recursive:true});await page.screenshot({path:'.local/excel-verification/desktop.png'});
  await page.setViewportSize({width:390,height:850});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect((await editor.locator('.office-virtual-sheet').boundingBox())!.height).toBeGreaterThan(300);await page.screenshot({path:'.local/excel-verification/mobile.png'});
  await page.evaluate(()=>{document.documentElement.style.setProperty('--mobile-viewport-height','360px');document.documentElement.style.setProperty('--mobile-viewport-top','24px');});expect(await dialog.boundingBox()).toMatchObject({x:0,y:64,width:390,height:320});expect((await editor.locator('.office-virtual-sheet').boundingBox())!.height).toBeGreaterThan(60);
  expect((await docs.get(thread,doc.id)).revision).toBe(0);expect(errors).toEqual([]);
 }finally{await context.close();}
},70000);

it('saves to the captured session before exiting and preserves formulas, styles and other worksheets',async()=>{
 const {context,page,editor,dialog,doc,source,original,errors}=await fixture('表格保存退出');let release=()=>{};
 try{
  await editor.getByRole('textbox',{name:'预算 B2',exact:true}).fill('7');await editor.getByRole('textbox',{name:'预算 C2',exact:true}).fill('=SUM(B2,3)');
  await page.getByRole('tab',{name:'工作区',exact:true}).click();await page.getByRole('combobox',{name:'文件所属会话',exact:true}).selectOption(appOther);await page.getByRole('tab',{name:doc.name,exact:false}).click();
  let pending=false;const gate=new Promise<void>(done=>release=done);await page.route('**/content',async route=>{if(route.request().method()!=='POST')return route.continue();expect(route.request().url()).toContain(`/sessions/${thread}/`);pending=true;await gate;await route.continue();});
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await expect.poll(()=>pending).toBe(true);expect(await dialog.isVisible()).toBe(true);expect(await dialog.getByRole('button',{name:'放弃修改并关闭',exact:true}).isDisabled()).toBe(true);
  release();await dialog.waitFor({state:'detached',timeout:30000});expect((await docs.get(thread,doc.id)).revision).toBe(1);
  // A writable Session file is updated in place. Its initial version stays immutable.
  expect((await docs.downloadNative(thread,doc.id,0)).bytes).toEqual(original);
  const updated=(await docs.downloadNative(thread,doc.id,1)).bytes;
  expect(updated).not.toEqual(original);
  expect(await readFile(source)).toEqual(updated);
  const output=join(home,'saved.xlsx');await writeFile(output,updated);
  const saved=JSON.parse(execFileSync(fixturePython,['-c','from openpyxl import load_workbook\nimport json,sys\nw=load_workbook(sys.argv[1]);s=w["预算"];print(json.dumps({"value":s["B2"].value,"formula":s["C2"].value,"bold":s["B2"].font.bold,"color":s["B2"].font.color.rgb,"format":s["B2"].number_format,"other":w["参考"]["A1"].value}))',output],{encoding:'utf8'}));
  expect(saved).toEqual({value:7,formula:'=SUM(B2,3)',bold:true,color:'00FF0000',format:'0.00',other:'原有参考'});
  await openWorkbook(page,doc.name);expect(await editor.getByRole('textbox',{name:'预算 B2',exact:true}).inputValue()).toBe('7');expect(await editor.getByRole('textbox',{name:'预算 C2',exact:true}).inputValue()).toBe('=SUM(B2,3)');expect(errors).toEqual([]);
 }finally{release();await context.close();}
},70000);

it('keeps failed Excel saves open and reconciles a lost committed response without creating another version',async()=>{
 const {context,page,editor,dialog,doc}=await fixture('表格回执');const requests:unknown[]=[];
 try{
  await editor.getByRole('textbox',{name:'预算 B2',exact:true}).fill('9');await page.route('**/content',async route=>{if(route.request().method()!=='POST')return route.continue();requests.push(route.request().postDataJSON());if(requests.length===1){await route.fetch();await route.fulfill({status:503,json:{error:'模拟表格回执丢失'}});}else await route.continue();});
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await dialog.getByRole('alert').filter({hasText:'模拟表格回执丢失'}).waitFor({timeout:30000});expect(await dialog.isVisible()).toBe(true);expect((await docs.get(thread,doc.id)).revision).toBe(1);
  await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await dialog.waitFor({state:'detached',timeout:30000});expect(requests).toHaveLength(2);expect(requests[1]).toEqual(requests[0]);expect((await docs.get(thread,doc.id)).revision).toBe(1);
 }finally{await context.close();}
},70000);

it('retains an Excel draft on conflict and offers continue or explicit discard',async()=>{
 const {context,page,editor,dialog,doc}=await fixture('表格冲突');
 try{
  await editor.getByRole('textbox',{name:'预算 B2',exact:true}).fill('11');await page.route('**/content',route=>route.request().method()==='POST'?route.fulfill({status:409,json:{error:'表格版本冲突'}}):route.continue());
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await dialog.getByRole('alert').filter({hasText:'表格版本冲突'}).waitFor();await dialog.getByRole('button',{name:'继续编辑',exact:true}).click();expect(await editor.getByRole('textbox',{name:'预算 B2',exact:true}).inputValue()).toBe('11');
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();await dialog.getByRole('button',{name:'放弃修改并关闭',exact:true}).click();await dialog.waitFor({state:'detached'});expect((await docs.get(thread,doc.id)).revision).toBe(0);
 }finally{await context.close();}
},70000);
