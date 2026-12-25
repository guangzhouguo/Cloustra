import {expect,it,vi} from 'vitest';
import {chromium} from 'playwright-core';
import {ChromeCapture} from '../src/server/browser/chrome/capture.js';
import {unpackChromeWire} from '../src/shared/chrome-wire.js';
import type {ChromeDelta,ChromeNode} from '../src/shared/chrome-browser.js';
const flat=(nodes:ChromeNode[]):ChromeNode[]=>nodes.flatMap(n=>[n,...flat(n.children??[])]);
it('publishes an initial prefix while later collection is held and snapshots reuse it without reading Chrome',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined,release=()=>{},blocked=false;const gate=new Promise<void>(r=>release=r),expose=page.exposeBinding.bind(page);
 const changes:ChromeDelta[]=[];
 try{await page.setContent('<h1 id="head">First content</h1><input id="edit">'+Array.from({length:1300},(_,i)=>'<p id="p'+i+'">Paragraph '+i+'</p>').join('')+'<footer id="tail">Last content</footer>');
  vi.spyOn(page,'exposeBinding').mockImplementation(async(name,callback)=>expose(name,async(source,value)=>{const event=typeof value==='string'?unpackChromeWire<any>(JSON.parse(value)):value;if(!blocked&&event?.ops?.some((op:any)=>op.kind==='insert')){blocked=true;await gate;}return callback(source,value);}));
  capture=await ChromeCapture.attach(page,{documentId:'progressive',onChange:(d:ChromeDelta)=>changes.push(d),progressive:true});
  await expect.poll(()=>blocked,{timeout:1000}).toBe(true);const evaluate=vi.spyOn(page,'evaluate');evaluate.mockImplementation(async()=>{throw Error('Snapshot must not rescan Chrome');});
  const prefix=await (capture as any).snapshotState({progressive:true});expect(flat(prefix.nodes).some(n=>n.attrs?.id==='head')).toBe(true);expect(flat(prefix.nodes).some(n=>n.attrs?.id==='tail')).toBe(false);evaluate.mockRestore();
  await page.evaluate(()=>{document.querySelector('#head')!.textContent='Changed during collection';document.querySelector('#p5')!.remove();const p=document.createElement('p');p.id='new';p.textContent='Inserted during collection';document.body.prepend(p);});
  await page.locator('#edit').fill('typed while collecting');await capture.mark('lease',1);
  release();const completed=await capture.snapshotState();expect(flat(completed.nodes).some(n=>n.attrs?.id==='tail')).toBe(true);expect(JSON.stringify(completed)).toContain('Changed during collection');expect(flat(completed.nodes).filter(n=>n.attrs?.id==='new')).toHaveLength(1);expect(flat(completed.nodes).some(n=>n.attrs?.id==='p5')).toBe(false);
  expect(changes.findIndex(d=>d.appliedSeq===1)).toBe(changes.findIndex(d=>d.ops.some(op=>op.kind==='state'&&op.node.value==='typed while collecting')));
 }finally{release();await capture?.dispose();await browser.close();}
},15000);
it('stops an unfinished collector on disposal and rejects a pending complete snapshot',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined,release=()=>{},blocked=false;const gate=new Promise<void>(r=>release=r),expose=page.exposeBinding.bind(page);
 try{await page.setContent('<h1>First</h1>'+Array.from({length:1300},()=>'<p>Tail</p>').join(''));vi.spyOn(page,'exposeBinding').mockImplementation(async(name,callback)=>expose(name,async(source,value)=>{const event=typeof value==='string'?unpackChromeWire<any>(JSON.parse(value)):value;if(!blocked&&event?.ops?.some((op:any)=>op.kind==='insert')){blocked=true;await gate;}return callback(source,value);}));
  capture=await ChromeCapture.attach(page,{documentId:'dispose',onChange:()=>{},progressive:true} as any);await expect.poll(()=>blocked,{timeout:1000}).toBe(true);const waiting=capture.snapshotState().then(()=>false,()=>true);await capture.dispose();release();expect(await waiting).toBe(true);expect(await page.evaluate(()=>(window as any).__butlerChromeCollector.active)).toBe(false);
 }finally{release();await capture?.dispose();await browser.close();}
},10000);
