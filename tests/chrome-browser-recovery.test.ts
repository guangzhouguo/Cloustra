import {beforeAll,afterAll,it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ChromeCapture} from '../src/server/browser/chrome/capture.js';
import type {ChromeNode} from '../src/shared/chrome-browser.js';
let vite:Awaited<ReturnType<typeof createServer>>,browser:Browser,origin:string;
const flat=(nodes:ChromeNode[]):ChromeNode[]=>nodes.flatMap(n=>[n,...flat(n.children??[])]);
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;browser=await chromium.launch({channel:'chrome'});});
afterAll(async()=>{await browser?.close();await vite?.close();});
it('mirrors sibling insertion, reordering, extracted descendants and reinserted controls exactly',async()=>{
 const source=await browser.newPage(),mirror=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await source.setContent('<main><section id="old"><input id="edit" value="old"></section><p>A</p></main>');await mirror.goto(origin+'/tests/fixtures/chrome-browser-surface.html');await mirror.waitForFunction(()=>(window as any).ready);
 capture=await ChromeCapture.attach(source,{documentId:'structure',onChange:d=>{void mirror.evaluate(d=>(window as any).surface.patch(d),d);}});await mirror.evaluate(s=>(window as any).surface.snapshot(s),await capture.snapshotState());const frame=mirror.frameLocator('iframe');await frame.locator('#edit').waitFor();
 await source.evaluate(()=>document.querySelector('main')!.insertAdjacentHTML('afterbegin','<p>B</p><p>C</p>'));await expect.poll(()=>frame.locator('main > p').allTextContents()).toEqual(['B','C','A']);
 await source.evaluate(()=>{const main=document.querySelector('main')!,ps=[...main.querySelectorAll(':scope > p')];main.append(...ps.reverse());});await expect.poll(()=>frame.locator('main > p').allTextContents()).toEqual(['A','C','B']);
 await source.evaluate(()=>{const main=document.querySelector('main')!;main.prepend(document.querySelector('#edit')!);document.querySelector('#old')!.remove();});await expect.poll(()=>frame.locator('main > input').count()).toBe(1);expect(await mirror.evaluate(()=>(window as any).resync.length)).toBe(0);
 const node=flat(await capture.snapshot()).find(n=>n.attrs?.id==='edit')!;await source.evaluate(()=>{(window as any).saved=document.querySelector('#edit');(window as any).saved.remove();});await expect.poll(()=>frame.locator('#edit').count()).toBe(0);await source.evaluate(()=>document.querySelector('main')!.prepend((window as any).saved));await frame.locator('#edit').waitFor();await capture.apply({kind:'edit',nodeId:node.id,value:'returned'});expect(await source.locator('#edit').inputValue()).toBe('returned');
 await source.evaluate(()=>{const body=document.createElement('body');body.textContent='replacement body';document.body.replaceWith(body);});await expect.poll(async()=>JSON.stringify(await capture!.snapshot())).toContain('replacement body');
 }finally{await capture?.dispose();await source.close();await mirror.close();}
},20000);
it('retains editor identity and focus during recovery, and requires syncing an offline draft before submit',async()=>{
 const mirror=await browser.newPage(),source=await browser.newPage();let capture:ChromeCapture|undefined;try{await mirror.goto(origin+'/tests/fixtures/chrome-browser-surface.html');await mirror.waitForFunction(()=>(window as any).ready);
 await source.setContent('<input id="edit" value="old"><button onclick="window.submitted=document.querySelector(\'input\').value">Submit</button>');capture=await ChromeCapture.attach(source,{documentId:'recovery',onChange:()=>{}});const snapshot=await capture.snapshotState();
 await mirror.evaluate(s=>(window as any).surface.snapshot(s),snapshot);const frame=mirror.frameLocator('iframe'),input=frame.locator('#edit');await input.waitFor();await mirror.evaluate(()=>(window as any).acceptActions=false);await input.fill('offline draft');await input.evaluate(n=>{(window as any).original=n;(n as HTMLInputElement).setSelectionRange(2,5);});await mirror.waitForTimeout(50);
 await mirror.evaluate(s=>{(window as any).acceptActions=true;(window as any).surface.snapshot(s);},{...snapshot,revision:1});await mirror.waitForTimeout(50);expect(await input.inputValue()).toBe('offline draft');expect(await input.evaluate(n=>n===(window as any).original&&document.activeElement===n)).toBe(true);expect(await input.evaluate(n=>(n as HTMLInputElement).selectionStart)).toBe(2);
 const count=await mirror.evaluate(()=>(window as any).actions.length);await frame.getByText('Submit',{exact:true}).click();await mirror.waitForTimeout(50);expect(await mirror.evaluate(()=>(window as any).actions.length)).toBe(count);
 await mirror.evaluate(()=>(window as any).surface.syncDrafts());await expect.poll(()=>mirror.evaluate(()=>(window as any).actions.length)).toBe(count+1);expect(await mirror.evaluate(()=>(window as any).actions.at(-1))).toMatchObject({kind:'edit',value:'offline draft'});await capture.apply(await mirror.evaluate(()=>(window as any).actions.at(-1)));await frame.getByText('Submit',{exact:true}).click();await expect.poll(()=>mirror.evaluate(()=>(window as any).actions.length)).toBe(count+2);await capture.apply(await mirror.evaluate(()=>(window as any).actions.at(-1)));expect(await source.evaluate(()=>(window as any).submitted)).toBe('offline draft');
 }finally{await capture?.dispose();await source.close();await mirror.close();}
},15000);

it('initializes the collector under the supported tsx development runtime',async()=>{
 const script=`import {chromium} from 'playwright-core';import {ChromeCapture} from './src/server/browser/chrome/capture.ts';const b=await chromium.launch({channel:'chrome'});try{const p=await b.newPage();await p.setContent('<p>Hello</p>');const c=await ChromeCapture.attach(p,{documentId:'tsx',onChange:()=>{}});if(!JSON.stringify(await c.snapshot()).includes('Hello'))throw Error('missing document');await c.dispose();console.log('tsx-capture-ok')}finally{await b.close()}`;
 const result=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',script],{cwd:process.cwd(),timeout:15000});expect(result.stdout).toContain('tsx-capture-ok');
},20000);

it('preserves float and transformed form layout while keeping unsupported hidden media hidden',async()=>{
 const source=await browser.newPage(),mirror=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await source.setContent('<style>body{margin:0}main{width:300px;height:300px;position:relative}#a{float:left;width:100px;height:40px}#b{float:right;width:100px;height:40px}#search{position:absolute;left:150px;top:80px;transform:translateX(-50%);width:160px;height:40px;border-top:2px solid red;border-right:2px dashed blue;border-bottom:2px solid red;border-left:2px dashed blue}video{display:none}</style><main><div id="a">左列</div><div id="b">右列</div><textarea id="search"></textarea><video></video></main>');await mirror.goto(origin+'/tests/fixtures/chrome-browser-surface.html');await mirror.waitForFunction(()=>(window as any).ready);capture=await ChromeCapture.attach(source,{documentId:'layout',onChange:()=>{}});await mirror.evaluate(s=>(window as any).surface.snapshot(s),await capture.snapshotState());const frame=mirror.frameLocator('iframe');await frame.locator('#search').waitFor();
  for(const id of ['#a','#b','#search']){const expected=await source.locator(id).evaluate(n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};}),actual=await frame.locator(id).evaluate(n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};});expect(actual,id).toEqual(expected);}
  expect(await frame.getByText('此网页组件暂不支持：video',{exact:true}).isVisible()).toBe(false);expect(await frame.locator('#search').evaluate(n=>getComputedStyle(n).borderRightStyle)).toBe('dashed');
 }finally{await capture?.dispose();await source.close();await mirror.close();}
},15000);
