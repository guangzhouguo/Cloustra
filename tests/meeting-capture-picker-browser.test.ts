import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium,type Browser,type Page} from 'playwright-core';
import {afterAll,beforeAll,expect,it} from 'vitest';

const picker=pathToFileURL(resolve('native/desktop/meeting-capture-picker.html')).href;
const literalTitle='Report <b data-picker-test>Q4</b> & notes';
type PickerWindow=typeof window&{pickerEvents:(number|'cancel')[]};
let browser:Browser;
beforeAll(async()=>{
 browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
},20000);
afterAll(async()=>{await browser?.close();});

async function openPicker(mode:'default'|'narrow'|'keyboard'|'empty'='default'){
 const narrow=mode==='narrow';
 const page=await browser.newPage({viewport:narrow?{width:410,height:516}:{width:1280,height:800}});
 page.setDefaultTimeout(4000);
 await page.addInitScript(({mode,narrow,literalTitle})=>{
  const names=mode==='empty'?[]:narrow?Array.from({length:18},(_,i)=>'Window '+(i+1))
   :['整个屏幕','项目进度表','浏览器','会议纪要','设计稿',mode==='keyboard'?literalTitle:'季度报告'];
  const sources=names.map((name,index)=>{
   // Generated fixtures only. The test never enumerates real displays or windows.
   const image=document.createElement('canvas');
   image.width=480;image.height=270;
   const ctx=image.getContext('2d')!;
   const color=['#427dc9','#158b73','#7159b8','#cb7f2f'][index%4];
   ctx.fillStyle=color;ctx.fillRect(0,0,480,270);
   ctx.fillStyle='#f7f9fc';ctx.fillRect(42,22,396,226);
   ctx.fillStyle='#e1e7f0';ctx.fillRect(42,22,86,226);
   ctx.fillStyle=color;
   for(let i=0;i<7;i++)ctx.fillRect(160+i*36,210,22,-(40+(index*53+i*29)%110));
   const thumbnail=narrow&&(index===0||index===names.length-1)?'':image.toDataURL();
   return {name,screen:!narrow&&index===0,thumbnail,icon:''};
  });
  const events:(number|'cancel')[]=[];
  const state={language:narrow?'en':'zh-CN',dark:narrow,sources,selected:narrow||!names.length?-1:0};
  Object.assign(window,{pickerEvents:events,meetingPicker:{
   ready(callback:(data:typeof state)=>void){callback(state);},
   choose(index:number){events.push(index);},
   cancel(){events.push('cancel');}
  }});
 },{mode,narrow,literalTitle});
 await page.goto(picker);
 await page.getByRole('dialog').waitFor();
 return page;
}
const actions=(page:Page)=>page.evaluate(()=>(window as PickerWindow).pickerEvents);
async function preview(page:Page,name:string){
 const folder=process.env.BUTLER_TEST_ARTIFACTS;
 if(folder)await page.screenshot({path:join(folder,'preview-'+name+'.png'),animations:'disabled'});
}

it('shows three columns, distinguishes full-screen sharing and requires a single explicit confirmation',async()=>{
 const page=await openPicker();
 try{
  const choices=page.getByRole('radio'),selected=page.getByRole('radio',{checked:true});
  expect(await choices.count()).toBe(6);
  const positions=await choices.evaluateAll(rows=>rows.map(row=>{const {x,y}=row.getBoundingClientRect();return {x,y};}));
  expect(new Set(positions.slice(0,3).map(p=>p.y)).size).toBe(1);
  expect(new Set(positions.slice(0,3).map(p=>p.x)).size).toBe(3);
  expect(positions[3].y).toBeGreaterThan(positions[0].y);
  expect(positions[3].x).toBeCloseTo(positions[0].x,0);
  expect(await selected.count()).toBe(1);
  expect(await page.getByRole('radio',{name:'整个屏幕',exact:true}).getAttribute('aria-checked')).toBe('true');
  expect(await page.getByText('将共享屏幕上的所有内容').isVisible()).toBe(true);
  await preview(page,'screen');
  const item=page.getByRole('radio',{name:'项目进度表',exact:true});
  await item.click();
  expect(await item.getAttribute('aria-checked')).toBe('true');
  expect(await selected.count()).toBe(1);
  expect(await page.getByText('仅共享所选窗口').isVisible()).toBe(true);
  expect(await page.getByText('将共享屏幕上的所有内容').isVisible()).toBe(false);
  expect(await actions(page)).toEqual([]);
  await preview(page,'window');
  const start=page.getByRole('button',{name:'开始共享',exact:true});
  await start.dblclick();
  expect(await actions(page)).toEqual([1]);
 }finally{await page.close();}
},15000);

it('keeps the English actions reachable in a narrow dark picker with no default or thumbnail',async()=>{
 const page=await openPicker('narrow');
 try{
  const start=page.getByRole('button',{name:'Start sharing',exact:true});
  expect(await start.isDisabled()).toBe(true);
  expect(await page.getByRole('radio',{checked:true}).count()).toBe(0);
  expect(await page.getByRole('button',{name:'Close',exact:true}).isVisible()).toBe(true);
  const last=page.getByRole('radio',{name:'Window 18',exact:true});
  expect((await last.boundingBox())!.y).toBeGreaterThan(page.viewportSize()!.height);
  await preview(page,'narrow');
  await last.click();
  expect(await last.getAttribute('aria-checked')).toBe('true');
  expect(await start.isEnabled()).toBe(true);
  expect(await actions(page)).toEqual([]);
  expect(await page.getByRole('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth&&document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(await start.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight)).toBe(true);
  await preview(page,'scrolled');
  await start.click();
  expect(await actions(page)).toEqual([17]);
 }finally{await page.close();}
},15000);

it('moves keyboard focus by grid position and confirms separately, treating window titles as text',async()=>{
 const page=await openPicker('keyboard');
 try{
  const focused=page.locator('[role=radio]:focus[aria-checked=true]');
  await page.keyboard.press('ArrowRight');
  expect(await focused.innerText()).toBe('项目进度表');
  await page.keyboard.press('ArrowDown');
  expect(await focused.innerText()).toBe('设计稿');
  await page.keyboard.press('End');
  expect(await focused.innerText()).toBe(literalTitle);
  expect(await page.locator('[data-picker-test]').count()).toBe(0);
  await page.keyboard.press('Enter');
  expect(await actions(page)).toEqual([]);
  await page.getByRole('button',{name:'开始共享',exact:true}).press('Enter');
  expect(await actions(page)).toEqual([5]);
 }finally{await page.close();}
});

it('offers only cancellation when no sources are available',async()=>{
 const page=await openPicker('empty');
 try{
  expect(await page.getByRole('radio').count()).toBe(0);
  expect(await page.getByText('没有可共享的屏幕或窗口').isVisible()).toBe(true);
  expect(await page.getByRole('button',{name:'开始共享'}).isDisabled()).toBe(true);
  await page.keyboard.press('Enter');
  expect(await actions(page)).toEqual(['cancel']);
 }finally{await page.close();}
});

it.each(['取消','关闭','Escape'])('dismisses with %s without sharing the selected window',async control=>{
 const page=await openPicker();
 try{
  await page.getByRole('radio',{name:'会议纪要',exact:true}).click();
  if(control==='Escape')await page.keyboard.press('Escape');
  else await page.getByRole('button',{name:control,exact:true}).click();
  expect(await actions(page)).toEqual(['cancel']);
 }finally{await page.close();}
});
