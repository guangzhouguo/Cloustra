import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
let server:ViteDevServer,browser:Browser,origin:string;
const project='11111111-1111-4111-8111-111111111111',session='22222222-2222-4222-8222-222222222222',native='33333333-3333-4333-8333-333333333333';
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
it('shares one full directory across project/office/selector and applies a rename with no reread or body download',async()=>{
 const page=await browser.newPage(),reads:string[]=[],errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/**',route=>{const path=new URL(route.request().url()).pathname;reads.push(path);if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[{id:project,name:'Project',roots:[],nativeProjectId:null}],sessions:[{id:session,projectId:project,nativeThreadId:native,title:'Before',cwd:'',agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'now',summary:null}],observedAt:'now',sync:{available:true,note:''},liveCursor:'first'}});return route.fulfill({status:404,json:{error:'not part of directory fixture'}});});
 try{
  await page.goto(origin+'/tests/fixtures/workspace-directory-sharing.html');
  await page.getByTestId('project').filter({hasText:'Before'}).waitFor();await page.getByTestId('office').filter({hasText:'Before'}).waitFor();
  expect(reads.filter(path=>path==='/api/workspace/directory')).toHaveLength(1);expect(reads.every(path=>['/api/workspace/directory','/api/workspace/session-reads'].includes(path))).toBe(true);
  await page.evaluate(({session,native})=>{const f=(window as any).directoryFixture;f.rename(native,'Mine');f.push({type:'delta',base:'first',cursor:'second',changes:[{observedAt:'next',sessions:{remove:[],edits:[{index:0,id:session,set:{title:'Latest'},unset:[]}]}}]});f.finish('Mine');f.legacy();window.dispatchEvent(new Event('pageshow'));},{session,native});
  await page.getByTestId('project').filter({hasText:'Latest'}).waitFor();await page.getByTestId('office').filter({hasText:'Latest'}).waitFor();expect(await page.getByRole('option').textContent()).toBe('Latest');
  await page.waitForTimeout(300);expect(reads.filter(path=>path==='/api/workspace/directory')).toHaveLength(1);expect(reads.every(path=>['/api/workspace/directory','/api/workspace/session-reads'].includes(path))).toBe(true);expect(errors).toEqual([]);
  expect(await page.evaluate(()=>(window as any).directoryFixture.sent.filter((value:any)=>value.type==='workspace.watch').length)).toBe(1);
 }finally{await page.close();}
});
it('moves a newly running session ahead of a newer idle session and updates its UW badge from the directory delta',async()=>{
 const page=await browser.newPage(),reads:string[]=[];
 const other='55555555-5555-4555-8555-555555555555';
 const rows=[{id:session,projectId:project,nativeThreadId:native,title:'Older task',cwd:'',agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-12-01',summary:null,pendingInteractionCount:1},{id:other,projectId:project,nativeThreadId:null,title:'Recent task',cwd:'',agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-12-09',summary:null}];
 await page.route('**/api/**',route=>{const path=new URL(route.request().url()).pathname;reads.push(path);return path==='/api/workspace/directory'?route.fulfill({json:{projects:[{id:project,name:'Project',roots:[],nativeProjectId:null}],sessions:rows,observedAt:'now',sync:{available:true,note:''},liveCursor:'first'}}):route.fulfill({status:404,json:{error:'unused'}});});
 try{
  await page.goto(origin+'/tests/fixtures/workspace-directory-sharing.html');const sidebar=page.getByRole('complementary',{name:'办公室会话'});
  await sidebar.getByRole('button',{name:'查看 Recent task',exact:true}).waitFor();
  expect((await sidebar.locator('.office-sidebar-session').allTextContents())[0]).toContain('Recent task');
  await page.evaluate(({session,native})=>(window as any).directoryFixture.push({type:'delta',base:'first',cursor:'second',changes:[{observedAt:'next',sessions:{remove:[],edits:[{index:0,id:session,set:{pendingInteractionCount:3,summary:{id:native,provider:'codex',title:'Older task',cwd:'',updatedAt:'2026-12-01',archived:false,state:'active',stateSource:'native',latestTurn:{id:'new-turn',status:'inProgress'},capabilities:{read:true,send:true,interrupt:true}}},unset:[]}]}}]}),{session,native});
  await page.getByTestId('project').getByRole('status',{name:'3 项待你处理'}).waitFor();
  await expect.poll(async()=>(await sidebar.locator('.office-sidebar-session').allTextContents())[0]).toContain('Older task');
  expect(reads.filter(path=>path==='/api/workspace/directory')).toHaveLength(1);expect(reads.every(path=>['/api/workspace/directory','/api/workspace/session-reads'].includes(path))).toBe(true);
 }finally{await page.close();}
});
