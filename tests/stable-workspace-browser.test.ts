import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it('keeps desktop About actions and normal chats without development links or legacy room mains',async()=>{
 const vite=await createServer({define:{__BUTLER_RELEASE__:JSON.stringify({channel:'stable',version:'1.2.3'})},server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 await vite.listen();
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
  for(const english of [false,true]){
   const page=await browser.newPage({viewport:{width:english?390:1280,height:850}});
   page.setDefaultTimeout(8000);
   const calls:string[]=[],errors:string[]=[];
   page.on('pageerror',error=>errors.push(error.message));
   await page.route('**/api/**',route=>{calls.push(route.request().url());return route.fulfill({status:404,json:{}});});
   await page.goto(origin+'/tests/fixtures/stable-workspace.html'+(english?'?en':''));
   const about=english?'About Cloustra':'关于云舱Cloustra';
   try{
    await page.getByRole('button',{name:about,exact:true}).click();
    const modal=page.getByRole('dialog',{name:about,exact:true});
    await modal.getByText('1.2.3',{exact:true}).waitFor();
    expect(await modal.innerText()).not.toMatch(/稳定版|Stable/);
    const log=()=>page.locator('body').getAttribute('data-actions');
    const finish=(result:boolean|'reject')=>page.evaluate(detail=>window.dispatchEvent(new CustomEvent('finish-about-action',{detail})),result);
    expect(await log()).toBeNull();
    expect(await modal.getByRole('button').count()).toBe(4);
    expect(await modal.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
    if(english)expect(await modal.innerText()).not.toMatch(/\p{Script=Han}/u);
    const actions=[
     {id:'check',name:english?'Check for updates':'检查更新',failure:false,
      error:english?'Couldn’t check for updates. Try again later.':'暂时无法检查更新，请稍后重试。'},
     {id:'openFullDiskAccess',name:english?'Full Disk Access':'完全磁盘访问权限',failure:false,
      error:english?'Couldn’t open Full Disk Access settings. Try again later.':'无法打开完全磁盘访问权限设置，请稍后重试。'},
     {id:'quitAndStop',name:english?'Quit and stop host':'退出并停止后台',failure:'reject',
      error:english?'Couldn’t stop the host. Try again later.':'无法停止后台，请稍后重试。'},
    ] as const;
    const expected:string[]=[];
    for(const {id,name,failure,error} of actions){
     const action=modal.getByRole('button',{name,exact:true});
     await action.dblclick();
     expected.push(id);
     expect(await log()).toBe(expected.join(','));
     expect(await modal.getByRole('button',{disabled:true}).count()).toBe(3);
     await finish(failure);
     await modal.getByRole('alert').filter({hasText:error}).waitFor();
     await action.click();
     expected.push(id);
     expect(await log()).toBe(expected.join(','));
     await finish(true);
     await modal.getByRole('alert').waitFor({state:'hidden'});
     await action.waitFor();
    }
    await modal.locator('.dialog-close').click();
    await page.getByRole('button',{name:'Devices',exact:true}).click();
    const devices=page.locator('dialog.account-device-dialog');
    await devices.locator('summary').click();
    expect(await devices.innerText()).not.toMatch(/开发版|稳定版|一键开发|开发模式|Stable|Developer mode|Development/i);
    expect(await devices.locator('a[href*="8445"]').count()).toBe(0);
    expect(await devices.locator('.account-addresses a[href*="/computers/"]').count()).toBe(1);
    expect(await page.getByText('Legacy main',{exact:true}).count()).toBe(0);
    expect(await page.getByText('Regular chat',{exact:true}).count()).toBeGreaterThan(0);
    expect(calls.filter(url=>url.endsWith('/main')||url.includes('/coordination'))).toEqual([]);
   }finally{expect(errors).toEqual([]);await page.close();}
  }
 }finally{await browser.close();await vite.close();}
},40000);
