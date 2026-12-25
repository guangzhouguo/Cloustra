import {afterAll,beforeAll,expect,it} from 'vitest';import {chromium,type Browser} from 'playwright-core';
import {ChromeCapture} from '../src/server/browser/chrome/capture.js';
import type {ChromeNode} from '../src/shared/chrome-browser.js';
let browser:Browser;
beforeAll(async()=>{browser=await chromium.launch({channel:'chrome'});},30000);
afterAll(async()=>{await browser?.close();},30000);
const flat=(values:ChromeNode[]):ChromeNode[]=>values.flatMap(n=>[n,...flat(n.children??[])]);
it('delivers a trusted click to a visible moving control without waiting for decorative motion to stop',async()=>{
 const page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent('<style>@keyframes drift{from{transform:translateX(0)}to{transform:translateX(12px)}}button{width:220px;height:80px;margin:30px;animation:drift 997ms linear infinite alternate}</style><button id="run">Open next page</button>');await page.evaluate(()=>{(window as any).clicks=[];document.querySelector('button')!.addEventListener('click',e=>(window as any).clicks.push(e.isTrusted));});capture=await ChromeCapture.attach(page,{documentId:'moving-control',onChange:()=>{}});const node=flat(await capture.snapshot()).find(n=>n.attrs?.id==='run')!;await capture.apply({kind:'click',nodeId:node.id});expect(await page.evaluate(()=>(window as any).clicks)).toEqual([true]);
 }finally{await capture?.dispose();await page.close();}
},8000);

it('follows the intended control after pointer entry moves it away from another control underneath',async()=>{
 const page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent('<button id="under" style="position:absolute;left:30px;top:30px;width:120px;height:70px">Other action</button><button id="run" style="position:absolute;left:30px;top:30px;width:120px;height:70px">Intended action</button>');await page.evaluate(()=>{(window as any).clicks=[];const target=document.querySelector('#run') as HTMLElement;target.addEventListener('pointerenter',()=>target.style.left='300px',{once:true});for(const id of ['under','run'])document.getElementById(id)!.addEventListener('click',e=>(window as any).clicks.push([id,e.isTrusted]));});capture=await ChromeCapture.attach(page,{documentId:'hover-reposition',onChange:()=>{}});const node=flat(await capture.snapshot()).find(n=>n.attrs?.id==='run')!;await capture.apply({kind:'click',nodeId:node.id});expect(await page.evaluate(()=>(window as any).clicks)).toEqual([['run',true]]);
 }finally{await capture?.dispose();await page.close();}
},8000);

it('waits for an obscuring element to leave instead of sending the click to that element',async()=>{
 const page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent('<button id="run" style="position:absolute;left:30px;top:30px;width:220px;height:80px">Open</button><div id="cover" style="position:fixed;inset:0;background:white;z-index:2"></div>');await page.evaluate(()=>{(window as any).clicks=[];document.querySelector('button')!.addEventListener('click',e=>(window as any).clicks.push(['button',e.isTrusted]));document.querySelector('#cover')!.addEventListener('click',()=> (window as any).clicks.push(['cover']));});capture=await ChromeCapture.attach(page,{documentId:'covered-control',onChange:()=>{}});const node=flat(await capture.snapshot()).find(n=>n.attrs?.id==='run')!,action=capture.apply({kind:'click',nodeId:node.id});await page.waitForTimeout(100);expect(await page.evaluate(()=>(window as any).clicks)).toEqual([]);await page.locator('#cover').evaluate(n=>n.remove());await action;expect(await page.evaluate(()=>(window as any).clicks)).toEqual([['button',true]]);
 }finally{await capture?.dispose();await page.close();}
},8000);

it.each(['self','ancestor'])('respects %s aria-disabled before dispatching a native click',async where=>{
 const page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent(`<div ${where==='ancestor'?'aria-disabled="true"':''}><button id="run" ${where==='self'?'aria-disabled="true"':''}>Disabled action</button></div>`);await page.evaluate(()=>{(window as any).clicks=[];document.querySelector('button')!.addEventListener('click',e=>(window as any).clicks.push(e.isTrusted));});capture=await ChromeCapture.attach(page,{documentId:'aria-disabled-'+where,onChange:()=>{}});const node=flat(await capture.snapshot()).find(n=>n.attrs?.id==='run')!,action=capture.apply({kind:'click',nodeId:node.id});await page.waitForTimeout(100);expect(await page.evaluate(()=>(window as any).clicks)).toEqual([]);await page.locator('[aria-disabled]').evaluate(n=>n.removeAttribute('aria-disabled'));await action;expect(await page.evaluate(()=>(window as any).clicks)).toEqual([true]);
 }finally{await capture?.dispose();await page.close();}
},8000);
