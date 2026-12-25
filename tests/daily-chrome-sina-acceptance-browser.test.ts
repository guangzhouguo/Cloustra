import {expect,it} from 'vitest';
import {chromium,webkit,type Page} from 'playwright-core';
import {mkdir,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {realDailyChrome} from './helpers/real-daily-chrome';
import {dailyChromeUi} from './helpers/daily-chrome-ui';
import type {DailyChromeSource} from '../src/server/browser/daily-chrome/source';
const evidence='.local/task-records/daily-chrome-sina-20261024';
const digest=(bytes:Buffer)=>({size:bytes.length,first:bytes.subarray(0,20).toString('hex'),last:bytes.subarray(-12).toString('hex'),sha256:createHash('sha256').update(bytes).digest('hex')});
async function imageDiagnostic(page:Page,source?:DailyChromeSource){
 const receiver=await page.frameLocator('iframe[title="主机 Chrome 网页"]').locator('body').evaluate(()=>({root:document.documentElement.style.cssText,images:[...document.querySelectorAll('figure img')].slice(0,5).map(n=>{const img=n as HTMLImageElement;return {src:img.src,width:img.naturalWidth,complete:img.complete};})})).catch(()=>null);
 const index=Math.max(0,receiver?.images.findIndex(n=>!n.width)??0),sourceImages=await source?.evaluate<Array<{src:string;width:number;complete:boolean}>>('([...document.querySelectorAll("figure img")].slice(0,5).map(n=>({src:n.currentSrc,width:n.naturalWidth,complete:n.complete})))').catch(()=>undefined),url=sourceImages?.[index]?.src;
 const tree=await source?.command({kind:'protocol',method:'Page.getResourceTree',params:{}}).catch(()=>null) as any;
 const original=url&&tree?await source!.command({kind:'protocol',method:'Page.getResourceContent',params:{frameId:tree.frameTree.frame.id,url}}).catch(()=>null) as any:null,recorded=url?source?.resources.byUrl(url):undefined;
 return {index,source:sourceImages,receiver,original:original?digest(Buffer.from(original.content,original.base64Encoded?'base64':'utf8')):null,recorded:recorded?{...digest(recorded.bytes),mime:recorded.mime,status:recorded.meta.status,streaming:recorded.meta.streaming}:null};
}
it.skipIf(process.env.BUTLER_SINA_ACCEPTANCE!=='1').each(['chrome','webkit'] as const)('renders real Sina mobile news with readable titles and local images in %s',async engine=>{
 const f=await realDailyChrome(),ui=await dailyChromeUi(f.service),client=await(engine==='chrome'?chromium.launch({channel:'chrome'}):webkit.launch()),owner={kind:'local'} as const;
 let page:Page|undefined;
 try{
  page=await client.newPage({viewport:engine==='chrome'?{width:390,height:844}:{width:820,height:1180},isMobile:true,hasTouch:true});await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');
  await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).fill('https://nba.sina.cn/');await page.getByRole('button',{name:'搜索或打开',exact:true}).tap();const frame=page.frameLocator('iframe[title="主机 Chrome 网页"]');
  await frame.locator('figure img').first().waitFor({timeout:20000});await expect.poll(()=>frame.locator('body').evaluate(()=>Math.min(...[...document.querySelectorAll('figure img')].slice(0,5).map(n=>(n as HTMLImageElement).naturalWidth))),{timeout:15000}).toBeGreaterThan(0);
  await expect.poll(()=>frame.locator('h2').first().evaluate(n=>parseFloat(getComputedStyle(n).fontSize))).toBeGreaterThanOrEqual(14);await page.waitForFunction(()=>document.querySelector('.chrome-browser')?.getAttribute('data-status')==='ready');
  const tab=f.service.list(owner).tabs.at(-1)!,source=f.service.host.get('local',tab.tabId),sourceMetrics=await source.evaluate<{root:string;scroll:number}>('({root:getComputedStyle(document.documentElement).fontSize,scroll:scrollY})');
  const metrics=await frame.locator('body').evaluate(()=>({root:getComputedStyle(document.documentElement).fontSize,heading:getComputedStyle(document.querySelector('h2')!).fontSize,images:[...document.querySelectorAll('figure img')].filter(n=>(n as HTMLImageElement).naturalWidth>0).length,credit:document.querySelector('cite')?.textContent,semanticFallbacks:document.querySelectorAll('figure [data-chrome-full],cite [data-chrome-full],figure[data-chrome-full],cite[data-chrome-full]').length}));
  expect(metrics.root).toBe(sourceMetrics!.root);expect(metrics.semanticFallbacks).toBe(0);expect(metrics.credit).not.toContain('Mac 渲染');const actions:any[]=[];page.on('request',r=>{if(r.url().endsWith('/chrome/command'))actions.push(...(r.postDataJSON().commands??[r.postDataJSON()]));});
  await frame.locator('body').evaluate(()=>scrollTo(0,300));await expect.poll(()=>frame.locator('body').evaluate(()=>scrollY)).toBeGreaterThan(100);expect(await source.evaluate('scrollY')).toBe(sourceMetrics!.scroll);expect(actions.filter(c=>['scroll','viewport'].includes(c.action?.kind))).toEqual([]);
  await mkdir(evidence,{recursive:true});await page.locator('.chrome-browser').screenshot({path:evidence+'/isolated-'+engine+'.png'});await writeFile(evidence+'/isolated-'+engine+'.json',JSON.stringify({engine,source:sourceMetrics,receiver:metrics,commands:actions.map(c=>c.action?.kind)},null,2));
 }catch(error){const tab=f.service.list(owner).tabs.at(-1);if(page)console.info('Sina image diagnostics',JSON.stringify(await imageDiagnostic(page,tab?f.service.host.get('local',tab.tabId):undefined)));throw error;
 }finally{await client.close();await ui.close();await f.close();}
},60000);
