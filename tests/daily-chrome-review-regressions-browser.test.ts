import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {CHROME_COLLECTOR_SCRIPT} from '../src/server/browser/chrome/collector-script';
import {CHROME_ATTRS,CHROME_LIMITS,CHROME_STYLES,CHROME_TAGS,type ChromeDelta,type ChromeNode} from '../src/shared/chrome-browser';
import {unpackChromeWire} from '../src/shared/chrome-wire';

it.each(['chrome','webkit'] as const)('keeps replacement cells with the same HTML ids when old collector nodes are removed in %s',async engine=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await(engine==='chrome'?chromium.launch({channel:'chrome'}):webkit.launch());
 try{
  const source=await browser.newPage({offline:true}),page=await browser.newPage();
  const documentId='mail-rows',options={documentId,tags:CHROME_TAGS,attrs:CHROME_ATTRS,styles:CHROME_STYLES,
   nodeLimit:CHROME_LIMITS.nodes,depthLimit:CHROME_LIMITS.depth,resources:{},localRendering:true};
  const rows=Array.from({length:50},(_,r)=>'<tr style="height:36px;background:#e8f0fe">'+
   Array.from({length:10},(_,c)=>`<td id="cell-${r}-${c}">${r}.${c}</td>`).join('')+'</tr>');
  await source.setContent('<table>'+rows.join('')+'</table>');
  const deltas:ChromeDelta[]=[];
  await source.exposeBinding('__butlerChromeEmit',(_source,data:string)=>{deltas.push(unpackChromeWire(JSON.parse(data)));});
  const nodes=await source.evaluate<ChromeNode[]>('('+CHROME_COLLECTOR_SCRIPT+')('+JSON.stringify(options)+')');
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');
  await page.waitForFunction(()=>(window as any).ready);
  await page.evaluate(value=>(window as any).surface.snapshot(value),
   {documentId,revision:0,url:'https://source.example/',title:'Inbox',projection:{localScroll:true,canonical:true},nodes});
  const frame=page.frameLocator('iframe');
  await expect.poll(()=>frame.locator('td').count()).toBe(500);
  // The row containers survive. The site recycles only the visible cells,
  // keeping their HTML ids while the collector assigns fresh numeric ids.
  await source.evaluate(async()=>{
   for(const row of [...document.querySelectorAll('tr')].slice(0,10)){
    row.replaceChildren(...[...row.cells].map(cell=>{
     const next=cell.cloneNode(true) as HTMLTableCellElement;
     next.textContent='new '+cell.textContent;return next;
    }));
   }
   await Promise.resolve();
   await (window as any).__butlerChromeCollector.flush();
  });
  expect(deltas).toHaveLength(1);
  const delta=deltas[0],firstRemove=delta.ops.findIndex(op=>op.kind==='remove');
  expect(delta.ops.slice(0,firstRemove).filter(op=>op.kind==='insert'&&op.node.tag==='td')).toHaveLength(100);
  await page.evaluate(value=>new Promise<void>(resolve=>{
   const surface=(window as any).surface;
   surface.onRendered((_id:string,revision:number)=>{if(revision===value.revision)resolve();});
   surface.patch(value);
  }),delta);
  expect(await frame.locator('tr').count()).toBe(50);
  const empty=await frame.locator('tr').evaluateAll(rows=>rows.flatMap((row,i)=>row.childElementCount===10?[]:[i+1]));
  expect(empty).toEqual([]);
  expect(await frame.locator('#cell-0-0').textContent()).toBe('new 0.0');
  expect(await frame.locator('#cell-10-0').textContent()).toBe('10.0');
  expect(await page.evaluate(()=>(window as any).resync)).toEqual([]);
 }finally{await browser.close();await vite.close();}
},30000);
it.each(['chrome','webkit'] as const)('reconciles adopted preview text and removes obsolete raw subtrees in %s',async engine=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await(engine==='chrome'?chromium.launch({channel:'chrome'}):webkit.launch());
 try{
  const page=await browser.newPage();await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);
  await page.evaluate(()=>{const surface=(window as any).surface;surface.snapshot({documentId:'preview-adoption',revision:0,url:'https://source.example/',projection:{localScroll:true,canonical:false},nodes:[{id:1,tag:'body',children:[]}]});surface.network({version:1,documentId:'preview-adoption',cursor:1,more:false,events:[{kind:'html',tokens:[{kind:'start',tag:'p',attrs:{id:'first'}},{kind:'text',text:'Prefix'},{kind:'end',tag:'p'},{kind:'start',tag:'p',attrs:{id:'removed'}},{kind:'text',text:'Removed by script'},{kind:'end',tag:'p'},{kind:'start',tag:'span',attrs:{}},{kind:'text',text:'Idless obsolete'},{kind:'end',tag:'span'}]}]});});
  const frame=page.frameLocator('iframe');await frame.locator('#removed').waitFor();
  await page.evaluate(()=>(window as any).surface.snapshot({documentId:'preview-adoption',revision:1,url:'https://source.example/',projection:{localScroll:true,canonical:true},nodes:[{id:1,tag:'body',children:[{id:2,tag:'p',attrs:{id:'first'},children:[{id:3,text:'Updated prefix'}]},{id:4,tag:'span',children:[{id:5,text:'Canonical idless'}]}]}]}));
  await expect.poll(()=>frame.locator('body').textContent()).toBe('Updated prefixCanonical idless');expect(await frame.locator('#removed').count()).toBe(0);
 }finally{await browser.close();await vite.close();}
},15000);
