import {expect,it,onTestFailed} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
it('keeps the unified dragged launcher at its preferred position through keyboard resize, pan and close',async()=>{
  let stage='starting browser';
  onTestFailed(()=>console.error(`Companion browser test stopped at: ${stage}`));
  const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const port=(server.httpServer!.address() as {port:number}).port;
    const page=await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(5000);
    await page.addInitScript(()=>{
      const viewport=Object.assign(new EventTarget(),{width:390,height:844,offsetLeft:0,offsetTop:0,scale:1});
      Object.defineProperty(window,'visualViewport',{value:viewport,configurable:true});
    });
    stage='loading fixture';await page.goto(`http://127.0.0.1:${port}/tests/fixtures/companion-position.html`);
    const selectors=['.uw-bubble'];
    expect(await page.locator('.magic-space-bubble').count()).toBe(0);
    for(const [index,selector] of selectors.entries()){
      stage=`dragging ${selector}`;const button=page.locator(selector);await button.waitFor();
      await expect.poll(()=>button.evaluate(el=>(el.parentElement as HTMLElement).style.top)).not.toBe('');
      const box=(await button.boundingBox())!;
      await page.mouse.move(box.x+23,box.y+23);await page.mouse.down();await page.mouse.move(85+index*100,230,{steps:6});await page.mouse.up();
    }
    const positions=()=>Promise.all(selectors.map(selector=>page.locator(selector).evaluate(el=>({x:Math.round(el.getBoundingClientRect().left-(window.visualViewport?.offsetLeft??0)),y:Math.round(el.getBoundingClientRect().top-(window.visualViewport?.offsetTop??0))}))));
    const preferred=await positions();
    const saved=await page.evaluate(()=>JSON.stringify(localStorage));
    await page.getByRole('textbox',{name:'发送消息'}).focus();
    for(const geometry of [{height:480,offsetTop:0},{height:480,offsetTop:45},{height:480,offsetTop:0},{height:460,offsetTop:45},{height:844,offsetTop:0}]){
      stage=`viewport ${geometry.height}/${geometry.offsetTop}`;await page.evaluate(geometry=>{Object.assign(window.visualViewport!,geometry);window.visualViewport!.dispatchEvent(new Event('resize'));window.visualViewport!.dispatchEvent(new Event('scroll'));},geometry);
      await expect.poll(()=>page.evaluate(()=>document.documentElement.style.getPropertyValue('--mobile-viewport-height'))).toBe(`${geometry.height}px`);
      await expect.poll(()=>page.evaluate(()=>document.documentElement.style.getPropertyValue('--mobile-viewport-top'))).toBe(`${geometry.offsetTop}px`);
      stage=`animation frames ${geometry.height}/${geometry.offsetTop}`;await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      stage=`positions ${geometry.height}/${geometry.offsetTop}`;await expect.poll(positions).toEqual(preferred);
      for(const selector of selectors){const box=(await page.locator(selector).boundingBox())!;expect(box.y+box.height).toBeLessThanOrEqual(geometry.height+geometry.offsetTop);}
      expect(await page.getByRole('textbox',{name:'发送消息'}).evaluate(el=>el===document.activeElement)).toBe(true);
      expect(await page.evaluate(()=>JSON.stringify(localStorage))).toBe(saved);
    }
    // A bottom preference is temporarily clipped, including across opening Mspace.
    stage='dragging to bottom';const uw=page.locator('.uw-bubble'),box=(await uw.boundingBox())!;
    await page.mouse.move(box.x+23,box.y+23);await page.mouse.down();await page.mouse.move(185,650,{steps:6});await page.mouse.up();
    const lower=await positions();
    await page.evaluate(()=>{Object.assign(window.visualViewport!,{height:400});window.visualViewport!.dispatchEvent(new Event('resize'));});
    await expect.poll(()=>uw.evaluate(el=>el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(400);
    stage='opening Mspace';await uw.click();
    expect(await page.locator('body').getAttribute('data-selection')).toBe('requested');
    expect(await page.locator('.companion-actions,.uw-panel').count()).toBe(0);
    await page.evaluate(()=>{Object.assign(window.visualViewport!,{height:844});window.visualViewport!.dispatchEvent(new Event('resize'));});
    await expect.poll(positions).toEqual(lower);
    stage='reloading fixture';await page.reload();await expect.poll(positions).toEqual(lower);
    // Rotation creates a new usable position, then height-only changes keep it.
    stage='rotation';await page.setViewportSize({width:760,height:390});
    await page.evaluate(()=>{Object.assign(window.visualViewport!,{width:760,height:390});window.visualViewport!.dispatchEvent(new Event('resize'));});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.style.getPropertyValue('--mobile-viewport-height'))).toBe('390px');
    // Choose high positions in portrait before rotation so neither requires clipping.
    for(const [index,selector] of selectors.entries()){
      const box=(await page.locator(selector).boundingBox())!;
      await page.mouse.move(box.x+23,box.y+23);await page.mouse.down();await page.mouse.move(85+index*100,120,{steps:6});await page.mouse.up();
    }
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>{Object.assign(window.visualViewport!,{width:390,height:844});window.visualViewport!.dispatchEvent(new Event('resize'));});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.style.getPropertyValue('--mobile-viewport-height'))).toBe('844px');
    const rotated=await positions();
    await page.getByRole('textbox',{name:'发送消息'}).focus();
    await page.evaluate(()=>{Object.assign(window.visualViewport!,{height:480});window.visualViewport!.dispatchEvent(new Event('resize'));});
    await expect.poll(positions).toEqual(rotated);
  }finally{await browser.close();await server.close();}
},30000);
