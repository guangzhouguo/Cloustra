import {beforeAll,afterAll,it,expect} from 'vitest';
import {mkdir} from 'node:fs/promises';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';

let server:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{
 await mkdir('.local/task-artifact-verification',{recursive:true});
 server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();});

async function observe(page:Page){
 const posts:string[]=[],external:string[]=[],errors:string[]=[];
 page.on('request',request=>{if(request.method()==='POST')posts.push(request.url());});page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>{if(new URL(route.request().url()).origin!==base){external.push(route.request().url());return route.abort();}return route.continue();});
 page.setDefaultTimeout(7000);
 return {posts,external,errors};
}

it('reads the saved Markdown inline at phone width without opening a page, writing, executing HTML or loading external images',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),seen=await observe(page),url=base+'/tests/fixtures/agent-task-artifacts.html';
 try{
  await page.goto(url);const report=page.getByRole('region',{name:'文档正文 docs/main-features-review.md',exact:true});
  await report.getByRole('heading',{name:'功能检查报告',exact:true}).waitFor();
  expect(await report.getByRole('cell',{name:'内嵌阅读',exact:true}).textContent()).toBe('内嵌阅读');
  expect(await report.getByText('第 25 条检查记录：保留原文。',{exact:true}).count()).toBe(1);
  expect(await report.locator('pre code').textContent()).toContain('const result =');
  expect(await report.locator('pre').evaluate(element=>element.scrollWidth>element.clientWidth)).toBe(true);
  expect(await report.evaluate(element=>element.scrollHeight>element.clientHeight)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(await report.locator('img,iframe,script').count()).toBe(0);expect(await report.locator('a[href^="javascript:"]').count()).toBe(0);
  expect(await page.evaluate(()=>Boolean((window as any).artifactScriptRan))).toBe(false);
  expect(await report.getByText('[图片：远程图片]',{exact:true}).isVisible()).toBe(true);
  expect(await page.getByRole('textbox').count()).toBe(0);expect(page.url()).toBe(url);expect(page.context().pages()).toHaveLength(1);
  await page.screenshot({path:'.local/task-artifact-verification/inline-phone.png',fullPage:true});
  expect(seen.posts).toEqual([]);expect(seen.external).toEqual([]);expect(seen.errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('switches complete delivered documents in place, excludes deleted and non-Markdown files, and renders updated saved text',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),seen=await observe(page),url=base+'/tests/fixtures/agent-task-artifacts.html?multiple';
 try{
  await page.goto(url);await page.getByRole('heading',{name:'功能检查报告',exact:true}).waitFor();
  const selector=page.getByLabel('交付文档选择',{exact:true});expect(await selector.locator('option').count()).toBe(2);
  await selector.selectOption('docs/second.MARKDOWN');const report=page.getByRole('region',{name:'文档正文 docs/second.MARKDOWN',exact:true});
  await report.getByRole('heading',{name:'第二份文档',exact:true}).waitFor();
  expect(await page.getByRole('heading',{name:'功能检查报告',exact:true}).count()).toBe(0);
  expect(await report.locator('table').evaluate(element=>element.scrollWidth>element.clientWidth)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.getByRole('button',{name:'更新已保存内容',exact:true}).click();expect(await selector.inputValue()).toBe('docs/second.MARKDOWN');
  await selector.selectOption('docs/main-features-review.md');await page.getByRole('heading',{name:'当前版本报告',exact:true}).waitFor();
  expect(await page.getByText('已删除的旧内容',{exact:false}).count()).toBe(0);expect(page.url()).toBe(url);expect(page.context().pages()).toHaveLength(1);
  expect(seen.posts).toEqual([]);expect(seen.external).toEqual([]);expect(seen.errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('keeps unverified and omitted-evidence limitations visible alongside the document',async()=>{
 const page=await browser.newPage(),seen=await observe(page);
 try{
  await page.goto(base+'/tests/fixtures/agent-task-artifacts.html?unverified&truncated');
  await page.getByRole('heading',{name:'功能检查报告',exact:true}).waitFor();
  expect(await page.getByText('产物尚未核验；这里显示已保存的文档内容，不代表已通过验收。',{exact:true}).isVisible()).toBe(true);
  expect(await page.getByText('部分交付文件未包含在当前页面；此处仅能阅读已取得的文档。',{exact:true}).isVisible()).toBe(true);
  expect(await page.getByRole('button',{name:/验收/}).count()).toBe(0);expect(seen.posts).toEqual([]);expect(seen.external).toEqual([]);expect(seen.errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each(['empty','deleted'])('keeps %s historical evidence readable without inventing a delivered document',async kind=>{
 const page=await browser.newPage(),seen=await observe(page);
 try{
  await page.goto(base+'/tests/fixtures/agent-task-artifacts.html?'+kind);await page.getByRole('heading',{name:'任务交付结果',exact:true}).waitFor();
  expect(await page.getByRole('region',{name:'交付文档',exact:true}).count()).toBe(0);expect(await page.getByText('已删除的旧内容',{exact:false}).count()).toBe(0);
  expect(seen.posts).toEqual([]);expect(seen.external).toEqual([]);expect(seen.errors).toEqual([]);
 }finally{await page.close();}
},30000);
