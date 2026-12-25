import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import sharp from 'sharp';

let server:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{
  server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;
  browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();});

async function palette(page:Page,toggle=false){
  return page.evaluate(toggle=>{
    if(toggle)document.querySelector<HTMLButtonElement>('.theme-toggle[aria-pressed]')!.click();
    const selectors=['html','.application-rail','.sidebar','.codex-thread-row.selected','.sidebar .button','.main','.topbar','.message-bubble','.synced-image-thumbnail','.codex-controls','.codex-composer-wrap','.codex-composer','textarea','.codex-composer .button','.uw-bubble'];
    return Object.fromEntries(selectors.map(selector=>{
      const style=getComputedStyle(document.querySelector(selector)!);
      return [selector,{background:style.backgroundColor,color:style.color,border:style.borderTopColor}];
    }));
  },toggle);
}

async function paintedBackground(page:Page,selector:string){
  const image=await page.locator(selector).screenshot();
  const {data,info}=await sharp(image).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const offset=(Math.min(4,info.height-1)*info.width+Math.min(4,info.width-1))*info.channels;
  return [...data.subarray(offset,offset+3)];
}

it.each((['light','dark'] as const).flatMap(colorScheme=>[{width:1440,height:900},{width:390,height:844}].map(viewport=>({colorScheme,viewport}))))('switches chat colors both ways with a $colorScheme system ($viewport.width px)',async({colorScheme,viewport})=>{
  const page=await browser.newPage({viewport,colorScheme});
  try{
    await page.addInitScript(()=>localStorage.setItem('mac-butler.theme','light'));
    await page.goto(origin+'/tests/fixtures/theme.html');
    await page.getByRole('button',{name:'夜晚主题'}).waitFor();
    const day=await palette(page);
    await page.getByRole('button',{name:'夜晚主题'}).click();
    const night=await palette(page);
    expect(night['.main'].background).toBe('rgb(21, 24, 30)');
    expect(night['.codex-thread-row.selected'].background).toBe('rgb(44, 59, 85)');
    expect(night['.sidebar .button'].background).not.toBe(day['.sidebar .button'].background);
    expect(await page.getByRole('button',{name:'夜晚主题'}).getAttribute('aria-pressed')).toBe('true');
    expect(await paintedBackground(page,'.main-body')).toEqual([21,24,30]);
    // Read in the same task as the click: no animation frame or hover should
    // be needed to release old colors, including in a hidden desktop view.
    expect(await palette(page,true)).toEqual(day);
    expect(await page.locator('html').getAttribute('data-theme')).toBe('light');
    expect(await paintedBackground(page,'.main-body')).toEqual([245,246,248]);
    expect(await page.locator('meta[name="theme-color"]').getAttribute('content')).toBe('#f5f6f8');
    expect(await palette(page,true)).toEqual(night);
    expect(await paintedBackground(page,'.main-body')).toEqual([21,24,30]);
    expect(await palette(page,true)).toEqual(day);
    expect(await paintedBackground(page,'.main-body')).toEqual([245,246,248]);
    // Color changes must not be left to animation frames in hidden views.
    // Retain the separate shadow feedback for normal button interactions.
    expect(await page.locator('.sidebar .button').evaluate(element=>getComputedStyle(element).transitionProperty)).toBe('box-shadow');
  }finally{await page.close();}
},30000);

it.each([{width:1440,height:900},{width:390,height:844}])('follows system appearance changes while the chat stays open ($width px)',async viewport=>{
  const page=await browser.newPage({viewport,colorScheme:'light'});
  try{
    await page.goto(origin+'/tests/fixtures/theme.html');
    await page.getByRole('button',{name:'夜晚主题'}).waitFor();
    await expect.poll(()=>page.locator('html').getAttribute('data-theme')).toBe('light');
    const day=await palette(page);
    // This is the OS appearance signal, with no application theme-button click.
    await page.emulateMedia({colorScheme:'dark'});
    await expect.poll(()=>page.locator('html').getAttribute('data-theme')).toBe('dark');
    const night=await palette(page);
    expect(night['.main'].background).toBe('rgb(21, 24, 30)');
    expect(night['.sidebar'].background).toBe('rgb(28, 32, 39)');
    expect(night['.codex-composer'].background).not.toBe(day['.codex-composer'].background);
    expect(await paintedBackground(page,'.main-body')).toEqual([21,24,30]);
    await page.emulateMedia({colorScheme:'light'});
    await expect.poll(()=>page.locator('html').getAttribute('data-theme')).toBe('light');
    expect(await palette(page)).toEqual(day);
    expect(await paintedBackground(page,'.main-body')).toEqual([245,246,248]);
    await page.emulateMedia({colorScheme:'dark'});
    await expect.poll(()=>page.locator('html').getAttribute('data-theme')).toBe('dark');
    expect(await palette(page)).toEqual(night);
    expect(await page.evaluate(()=>localStorage.getItem('mac-butler.theme'))).toBeNull();
  }finally{await page.close();}
},30000);

it('keeps an explicit in-app choice when the system appearance changes',async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'light'});
  try{
    await page.goto(origin+'/tests/fixtures/theme.html');
    await page.getByRole('button',{name:'夜晚主题'}).click();
    const chosen=await palette(page);
    expect(await page.evaluate(()=>localStorage.getItem('mac-butler.theme'))).toBe('dark');
    await page.emulateMedia({colorScheme:'dark'});
    await page.emulateMedia({colorScheme:'light'});
    expect(await palette(page)).toEqual(chosen);
  }finally{await page.close();}
},30000);
