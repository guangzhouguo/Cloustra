import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

for(const mode of ['steering','expanded'])it(`preserves the retained activity disclosure and visible native record after ${mode} prepend`,async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:900,height:700}});page.setDefaultTimeout(5000);
    await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/history-activity.html?mode=${mode}`);
    await page.locator('.conversation-activity>summary').click();
    const before=await page.evaluate(()=>{
      const viewport=document.querySelector<HTMLElement>('[data-viewport]')!,record=[...document.querySelectorAll<HTMLElement>('.activity-records li')].find(node=>node.textContent?.includes('later-12'))!;
      const records=record.closest<HTMLElement>('.activity-records')!;
      records.scrollTop+=record.getBoundingClientRect().top-records.getBoundingClientRect().top-30;
      viewport.scrollTop+=record.getBoundingClientRect().top-viewport.getBoundingClientRect().top-80;
      return {offset:record.getBoundingClientRect().top-viewport.getBoundingClientRect().top,inner:record.getBoundingClientRect().top-records.getBoundingClientRect().top};
    });
    await page.getByRole('button',{name:'Load earlier',exact:true}).click();
    const after=await page.evaluate(()=>{
      const viewport=document.querySelector<HTMLElement>('[data-viewport]')!,record=[...document.querySelectorAll<HTMLElement>('.activity-records li')].find(node=>node.textContent?.includes('later-12'))!;
      const records=record.closest<HTMLElement>('.activity-records')!;
      return {open:record.closest('details')!.open,offset:record.getBoundingClientRect().top-viewport.getBoundingClientRect().top,inner:record.getBoundingClientRect().top-records.getBoundingClientRect().top,earlierOpen:[...document.querySelectorAll<HTMLDetailsElement>('.conversation-activity')].find(group=>group.textContent?.includes('earlier'))?.open};
    });
    expect(after.open).toBe(true);
    if(mode==='steering')expect(after.earlierOpen).toBe(false);
    expect(Math.abs(after.offset-before.offset)).toBeLessThan(2);expect(Math.abs(after.inner-before.inner)).toBeLessThan(2);
  }finally{await browser.close();await server.close();}
},30000);
