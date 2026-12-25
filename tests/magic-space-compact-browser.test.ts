import {expect,it} from 'vitest';import {createServer} from 'vite';import {chromium} from 'playwright-core';import {mkdir} from 'node:fs/promises';
it('uses compact file icons at phone/tablet widths and exposes keyboard/touch actions',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});await page.route('**/api/**',route=>route.fulfill({status:404,json:{error:'synthetic unavailable preview'}}));await page.goto(`http://127.0.0.1:${(server.httpServer!.address()as {port:number}).port}/tests/fixtures/magic-space-compact.html`);
  for(const width of [320,390,768]){await page.setViewportSize({width,height:844});const layout=await page.locator('.magic-space-grid').evaluate(el=>({columns:getComputedStyle(el).gridTemplateColumns.split(' ').length,overflow:document.documentElement.scrollWidth>innerWidth,thumb:el.querySelector('.magic-space-thumbnail')!.getBoundingClientRect().height,title:getComputedStyle(el.querySelector('.magic-space-card-title')!).webkitLineClamp}));expect(layout.overflow).toBe(false);expect(layout.thumb).toBe(56);expect(layout.title).toBe('2');if(width===390)expect(layout.columns).toBe(3);}
  await page.evaluate(()=>{document.documentElement.dataset.interfaceTheme='classic';});
  await page.setViewportSize({width:390,height:150});
  await page.locator('.magic-space-card').first().getByRole('button',{name:/更多操作/}).tap();
  const menu=page.getByRole('menu');
  expect(await menu.evaluate(el=>el.getBoundingClientRect().bottom<=window.innerHeight&&el.scrollHeight>el.clientHeight)).toBe(true);
  await menu.evaluate(async el=>{
   el.scrollTop=el.scrollHeight;
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  expect(await menu.isVisible()).toBe(true);
  expect(await menu.getByRole('menuitem').last().evaluate(el=>el.getBoundingClientRect().bottom<=window.innerHeight)).toBe(true);
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{document.documentElement.dataset.interfaceTheme='guo';});
  await page.setViewportSize({width:390,height:844});const first=page.locator('.magic-space-card').first();await first.getByRole('button',{name:/更多操作/}).tap();await page.getByRole('menuitem',{name:'版本历史',exact:true}).click();await page.getByRole('dialog',{name:'版本历史',exact:true}).waitFor();await page.getByRole('button',{name:'关闭版本历史',exact:true}).click();await first.getByRole('button',{name:/更多操作/}).focus();await page.keyboard.press('Enter');await page.getByRole('menuitem',{name:/移出 Magic Space/}).click();expect(await page.locator('.magic-space-card').count()).toBe(5);await page.getByRole('button',{name:'撤销移出'}).tap();expect(await page.locator('.magic-space-card').count()).toBe(6);await page.locator('.magic-space-card-open').first().tap();expect(await page.locator('output').textContent()).toContain('0-');await mkdir('.local/test-artifacts/magic-compact',{recursive:true});await page.screenshot({path:'.local/test-artifacts/magic-compact/phone.png'});
 }finally{await browser.close();await server.close();}
},20000);
