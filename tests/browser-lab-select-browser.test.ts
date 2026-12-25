import {expect,it} from 'vitest';
import {createBrowserLabFixture} from './helpers/browser-lab-fixture';
it('uses one native value lane for keyboard selection without advancing the source twice',async()=>{
 const f=await createBrowserLabFixture({viewerEngine:'chromium',viewport:{width:430,height:900},delayMs:100});
 try{
  await f.source.evaluate(()=>{const select=document.createElement('select');select.id='keyboard-choice';select.size=3;select.innerHTML='<option selected>a</option><option>b</option><option>c</option>';document.body.prepend(select);});
  await f.surface.locator('#keyboard-choice').focus();await f.viewer.keyboard.press('ArrowDown');
  expect(await f.surface.locator('#keyboard-choice').inputValue()).toBe('b');
  await expect.poll(()=>f.source.locator('#keyboard-choice').inputValue(),{timeout:4000}).toBe('b');
  expect(f.commands.filter(m=>m.t==='key'&&m.key==='ArrowDown')).toEqual([]);
 }finally{await f.close();}
},30_000);
it('inserts a textarea line break at the current local caret after an acknowledged edit',async()=>{
 const f=await createBrowserLabFixture({viewerEngine:'chromium',viewport:{width:430,height:900},delayMs:100});try{
  await f.source.evaluate(()=>{const area=document.createElement('textarea');area.id='caret-area';document.body.prepend(area);});
  const area=f.surface.locator('#caret-area');await area.fill('abcd');await expect.poll(()=>f.source.locator('#caret-area').inputValue()).toBe('abcd');await f.viewer.waitForTimeout(300);
  await area.press('ArrowLeft');await area.press('ArrowLeft');await area.press('Enter');await expect.poll(()=>f.source.locator('#caret-area').inputValue(),{timeout:4000}).toBe('ab\ncd');
 }finally{await f.close();}
},30_000);
it('keeps a rich line break at its local formatted selection',async()=>{
 const f=await createBrowserLabFixture({viewerEngine:'chromium',viewport:{width:430,height:900},delayMs:100});try{
  const rich=f.surface.locator('#rich');await rich.click();await rich.evaluate(el=>{const range=el.ownerDocument.createRange();range.setStart(el.querySelector('b')!.firstChild!,2);range.collapse(true);const selection=el.ownerDocument.getSelection()!;selection.removeAllRanges();selection.addRange(range);});
  await rich.press('Shift+Enter');await expect.poll(()=>f.source.locator('#rich b').innerHTML(),{timeout:4000}).toContain('Bo<br>ld');
 }finally{await f.close();}
},30_000);
it('WebKit inserts a textarea newline at the local caret after source confirmation',async()=>{
 const f=await createBrowserLabFixture({viewerEngine:'webkit',viewport:{width:820,height:1180},delayMs:100});try{
  await f.source.evaluate(()=>{const area=document.createElement('textarea');area.id='webkit-caret';document.body.prepend(area);});const area=f.surface.locator('#webkit-caret');await area.fill('abcd');await expect.poll(()=>f.source.locator('#webkit-caret').inputValue()).toBe('abcd');await f.viewer.waitForTimeout(300);await area.press('ArrowLeft');await area.press('ArrowLeft');await area.press('Enter');await expect.poll(()=>f.source.locator('#webkit-caret').inputValue(),{timeout:4000}).toBe('ab\ncd');
 }finally{await f.close();}
},30_000);
