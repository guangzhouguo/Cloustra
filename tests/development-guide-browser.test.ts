import {expect,it,vi} from 'vitest';
import {existsSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import express from 'express';
import {build,loadConfigFromFile} from 'vite';
import {chromium} from 'playwright-core';

it.each(['development','stable'] as const)('keeps the %s mobile guide in More tools and within each saved client scope',async channel=>{
 const root=mkdtempSync(join(tmpdir(),'butler-guide-browser-'));
 const outDir=join(root,'output');let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined,server:ReturnType<ReturnType<typeof express>['listen']>|undefined;
 try{
  symlinkSync(resolve('node_modules'),join(root,'node_modules'),'dir');
  writeFileSync(join(root,'AGENTS.md'),'# 共同开发约定\n\nBrowser guide fixture');writeFileSync(join(root,'CONTRIBUTING.md'),'# 协作开发\n\n只读文档。');
  writeFileSync(join(root,'index.html'),'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>');
  const client=resolve('src/client');
  writeFileSync(join(root,'main.tsx'),`
import {createElement as h} from 'react';
import {renderToStaticMarkup} from 'react-dom/server.browser';
import {ApplicationSwitchContext,MobileApplicationSwitcher} from ${JSON.stringify(join(client,'MobileApplicationSwitcher.tsx'))};
${['styles.css','mobile.css','mobile-navigation.css','theme.css'].map(file=>`import ${JSON.stringify(join(client,file))};`).join('\n')}
document.getElementById('root').innerHTML=renderToStaticMarkup(h('div',{className:'workspace-shell'},h('aside',{className:'sidebar open'},h(ApplicationSwitchContext.Provider,{value:{applications:[],selected:'codex',choose(){}}},h(MobileApplicationSwitcher)))));
`);
  vi.stubEnv('NODE_ENV','production');
  vi.stubEnv('BUTLER_BUILD_RELEASE',JSON.stringify({format:1,application:'mac-butler',version:'1.2.3',buildId:'guide-browser',builtAt:'2026-10-20T00:00:00.000Z',revision:'0123456789abcdef0123456789abcdef01234567',apiVersion:1,channel,tag:channel==='stable'?'v1.2.3':null}));
  const config=await loadConfigFromFile({command:'build',mode:'production'},resolve('vite.config.ts'));
  await build({...config!.config,root,configFile:false,logLevel:'silent',publicDir:false,build:{outDir,rollupOptions:{input:join(root,'index.html')}}});
  const prefixes=['/_developer-preview/r/guide-browser/','/computers/11111111-1111-4111-8111-111111111111/_client/guide-browser/'];
  const app=express();for(const prefix of prefixes)app.use(prefix,express.static(outDir));
  server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server!.once('listening',resolve));
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  for(const prefix of prefixes){
   await page.goto(origin+prefix);
   await page.getByText('更多',{exact:true}).click();
   const row=page.locator('.mobile-connection-status');await row.waitFor({state:'visible'});
   const link=page.getByRole('link',{name:'开发规则',exact:true});
   if(channel==='stable'){
    expect(await link.count()).toBe(0);
    expect((await page.request.get(origin+prefix+'assets/development-guide.html')).status()).toBe(404);
   }else{
    expect(await link.getAttribute('href')).toBe(origin+prefix+'assets/development-guide.html');
    const response=await page.request.get((await link.getAttribute('href'))!);
    expect(response.status()).toBe(200);expect(await response.text()).toContain('Browser guide fixture');
   }
   const layout=await row.evaluate(element=>{
    const bounds=element.getBoundingClientRect(),items=Array.from(element.children).map(child=>child.getBoundingClientRect());
    return {contained:items.every(item=>item.left>=bounds.left&&item.right<=bounds.right&&item.top>=bounds.top&&item.bottom<=bounds.bottom),overflow:document.body.scrollWidth>innerWidth};
   });
   expect(layout.contained).toBe(true);expect(layout.overflow).toBe(false);
   if(channel==='development'){
    await page.goto(origin+prefix+'assets/development-guide.html');
    expect(await page.getByRole('heading',{name:'AGENTS.md',exact:true}).isVisible()).toBe(true);
    expect(await page.locator('body').evaluate(element=>element.scrollWidth<=innerWidth)).toBe(true);
   }
  }
  expect(existsSync(join(outDir,'assets/development-guide.html'))).toBe(channel==='development');
 }finally{
  await browser?.close();if(server)await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));
  vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true});
 }
},30000);
