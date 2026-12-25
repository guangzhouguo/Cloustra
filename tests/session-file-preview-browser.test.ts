import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import sharp from 'sharp';
import {mkdirSync} from 'node:fs';

it.each(['preview','resolve'])('lets a phone reopen a file after a lost %s response without leaving a save-reconciliation warning',async phase=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(4000);page.setDefaultNavigationTimeout(15000);
  const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',computer='/computers/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',base=`/api/uw/codex/sessions/${thread}/documents`,envelopeIds:string[]=[];let previews=0,lookups=0;
  await page.route('**/api/**',route=>{
   const url=new URL(route.request().url()),path=url.pathname.slice(computer.length),json=(body:unknown)=>route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
   if(path===base+'/resolve'||path===base+'/preview'){
    const id=route.request().headers()['x-butler-request-id'];
    if(!id)return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'Legacy host requires an envelope ID'})});envelopeIds.push(id);
   }
   if(path===base+'/resolve')return ++lookups===1&&phase==='resolve'?route.abort('failed'):json({document:null});
   if(path===base+'/preview')return ++previews===1&&phase==='preview'?route.abort('failed'):json({id,threadId:thread,name:'SKILL.md',kind:'file',textKind:'md',pageCount:0,revision:0,sourcePath:'',sourceKey:'preview',latestSourceId:id,downloadUrl:base+'/previews/'+id+'/download?revision=0',marks:[],comments:[]});
   if(path===base+'/previews/'+id+'/text')return json({threadId:thread,documentId:id,kind:'md',revision:0,text:'# 预览恢复成功',encoding:'UTF-8'});
   return route.fulfill({status:404,body:'{}',contentType:'application/json'});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?text-preview=md&receipt-check=1&computer=${encodeURIComponent(computer)}`);
  await page.getByRole('button',{name:'阅读 SKILL.md',exact:true}).click();await page.getByRole('button',{name:'重新打开预览',exact:true}).waitFor();
  expect(await page.evaluate(()=>(window as any).linkFixture.pending())).toEqual([]);expect(phase==='preview'?previews:lookups).toBe(1);
  await page.getByRole('button',{name:'重新打开预览',exact:true}).click();await page.getByLabel('Markdown 预览').waitFor();
  expect(await page.getByLabel('Markdown 预览').innerText()).toContain('预览恢复成功');expect(phase==='preview'?previews:lookups).toBe(2);
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();await page.getByRole('button',{name:'阅读 SKILL.md',exact:true}).click();await page.getByLabel('Markdown 预览').waitFor();
  expect(phase==='preview'?previews:lookups).toBe(3);expect(await page.evaluate(()=>(window as any).linkFixture.pending())).toEqual([]);
  expect(new Set(envelopeIds).size).toBe(envelopeIds.length);for(const id of envelopeIds)expect(id).toMatch(/^[a-f0-9-]{36}$/);
 }finally{await browser.close();await server.close();}
},30000);

it.each(['md','txt'])('reads a linked %s file in the preview window, retries failures and never adds or edits it automatically',async kind=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(4000);page.setDefaultNavigationTimeout(15000);
  const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',computer='/computers/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',base=`/api/uw/codex/sessions/${thread}/documents`,reads:string[]=[],writes:string[]=[];
  let failure=true;const text='# 预览说明\n\n中文 **内容可读**\n\n<script>window.previewInjected=true</script>\n\n![远端图片](https://fixture.invalid/private.png)';
  await page.route('**/api/**',route=>{
   const request=route.request(),url=new URL(request.url()),path=url.pathname.slice(computer.length),json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
   if(request.method()==='POST')writes.push(path);
   if(path===base+'/resolve')return json({document:null});
   if(path===base+'/preview')return json({id,threadId:thread,name:'SKILL.'+kind,kind:'file',textKind:kind,pageCount:0,revision:0,sourcePath:'',sourceKey:'preview',latestSourceId:id,downloadUrl:base+'/previews/'+id+'/download?revision=0',marks:[],comments:[]});
   if(path===base+'/previews/'+id+'/text'){reads.push(url.pathname+url.search);return failure?json({error:'Synthetic text unavailable'},503):json({threadId:thread,documentId:id,kind,revision:0,text,encoding:'UTF-8'});}
   return json({error:'Unexpected synthetic request'},404);
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?text-preview=${kind}&computer=${encodeURIComponent(computer)}`);
  await page.getByRole('button',{name:'阅读 SKILL.'+kind,exact:true}).click();
  const preview=page.getByRole('dialog',{name:'文件预览：SKILL.'+kind,exact:true});await preview.getByRole('alert').waitFor();
  failure=false;await preview.getByRole('button',{name:'重试读取文本',exact:true}).click();
  const content=preview.getByLabel(kind==='md'?'Markdown 预览':'纯文本预览');await content.waitFor();
  expect(await content.innerText()).toContain(kind==='md'?'中文 内容可读':'中文 **内容可读**');
  expect(await preview.getByRole('button',{name:'保存新版本'}).count()).toBe(0);expect(await preview.getByRole('textbox').count()).toBe(0);
  expect(await preview.getByRole('button',{name:'加入 Magic Space',exact:true}).isEnabled()).toBe(true);
  expect(await content.locator('script,img').count()).toBe(0);expect(await page.evaluate(()=>(window as any).previewInjected)).toBeUndefined();
  expect(reads.every(path=>path===computer+base+'/previews/'+id+'/text?revision=0')).toBe(true);expect(reads.length).toBe(2);
  expect(writes.filter(path=>!path.endsWith('/resolve'))).toEqual([base+'/preview']);
  for(const width of [390,1100]){await page.setViewportSize({width,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect((await content.boundingBox())!.height).toBeGreaterThan(50);}
  if(kind==='md'){mkdirSync('.local/text-preview-fix',{recursive:true});await preview.screenshot({path:'.local/text-preview-fix/markdown-preview.png'});}
 }finally{await browser.close();await server.close();}
},30000);

it('reopens a project Markdown card at the live source while its M copy remains independent',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),thread='11111111-1111-4111-8111-111111111111',base=`/api/uw/codex/sessions/${thread}/documents`;
  const saved='22222222-2222-4222-8222-222222222222',first='33333333-3333-4333-8333-333333333333',next='44444444-4444-4444-8444-444444444444';
  const meta={threadId:thread,name:'equations.md',kind:'file',textKind:'md',revision:0,pageCount:0,marks:[],comments:[]};
  const path='/project/equations.md';let current:string|null=first;
  await page.route('**/api/**',route=>{
   const endpoint=new URL(route.request().url()).pathname,json=(data:unknown)=>route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
   if(endpoint===base+'/resolve')return json({document:{...meta,separateSource:true,id:saved,sourcePath:'/project/sessions/test/files/equations.md',downloadUrl:base+'/'+saved+'/download?revision=0'}});
   if(endpoint===base+'/preview'&&route.request().postDataJSON().path===path&&!current)return route.fulfill({status:404,contentType:'application/json',body:'{"error":"本机未找到该文件。"}'});
   if(endpoint===base+'/preview'&&route.request().postDataJSON().url===base+'/'+saved+'/download?revision=0')return json({...meta,id:saved,downloadUrl:base+'/previews/'+saved+'/download?revision=0'});
   if(endpoint===base+'/preview'&&route.request().postDataJSON().path===path)return json({...meta,id:current,sourcePath:'',downloadUrl:base+'/previews/'+current+'/download?revision=0'});
   for(const id of [first,next,saved])if(endpoint===base+'/previews/'+id+'/text')return json({threadId:thread,documentId:id,revision:0,kind:'md',encoding:'UTF-8',text:id===saved?'Independent copy':id===first?'First equation':'Updated equation'});
   return route.fulfill({status:404,contentType:'application/json',body:'{}'});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?receipt-check=1&source-link=${encodeURIComponent(path)}`);
  const card=page.getByRole('button',{name:'阅读 equations.md',exact:true});
  await card.click();await page.getByText('First equation',{exact:true}).waitFor({timeout:5000});
  current=next;
  // Click the same underlying card while the original preview window is still open.
  await card.dispatchEvent('click');
  await page.getByText('Updated equation',{exact:true}).waitFor({timeout:5000});
  expect(await page.getByRole('dialog').count()).toBe(1);
  current=null;
  await card.dispatchEvent('click');
  await page.getByText('Independent copy',{exact:true}).waitFor();
  expect(await page.getByText('原路径的文件已移除，当前显示 M 空间保存的副本。',{exact:true}).isVisible()).toBe(true);
 }finally{await browser.close();await server.close();}
},30000);

it('opens webpages in the browser without creating preview requests or pending operations on phones',async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage(),requests:string[]=[];
    page.setDefaultTimeout(5000);
    await context.route(url=>url.protocol==='https:',route=>route.fulfill({contentType:'text/html',body:'<p>External destination</p>'}));
    await page.route('**/api/**',route=>{
      const path=new URL(route.request().url()).pathname;requests.push(path);
      return route.fulfill(path.endsWith('/resolve')?{contentType:'application/json',body:JSON.stringify({document:null})}:{status:415,contentType:'application/json',body:JSON.stringify({error:'Synthetic file response'})});
    });
    await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?web-links=1`);
    const table=page.getByRole('region',{name:'消息表格'});await table.waitFor();
    for(const width of [390,320]){
      await page.setViewportSize({width,height:844});
      for(const [label,url] of [
        ['Release v1.0.0','https://github.com/example/project/releases/tag/v1.0.0'],
        ['源码 README','https://github.com/example/project/blob/main/README.md'],
        ['说明网页','https://example.test/docs/v2.3.4'],
      ]){
        const link=table.getByRole('link',{name:label,exact:true});await link.waitFor();
        const [popup]=await Promise.all([page.waitForEvent('popup'),link.click()]);
        await popup.waitForURL(url);await popup.close();
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    }
    expect(requests).toEqual([]);
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(await page.evaluate(()=>(window as any).linkFixture.pending())).toEqual([]);
    expect(await table.getByRole('button').count()).toBe(1);
    await table.getByRole('button',{name:'下载报告',exact:true}).click();
    await page.getByRole('button',{name:'重新打开预览',exact:true}).waitFor();
    expect(requests.filter(path=>path.endsWith('/preview')),await page.getByRole('dialog').innerText()).toHaveLength(1);
    expect(await page.evaluate(()=>(window as any).linkFixture.pending())).toEqual([]);
  }finally{await browser.close();await server.close();}
},30000);

it.each(['local','cloud','saved'] as const)('opens PDF citations on the requested page through the %s file scope',async mode=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const cloud=mode==='cloud',saved=mode==='saved',computer=cloud?'/computers/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa':'';
  const page=await browser.newPage({viewport:{width:cloud?390:1100,height:844}});page.setDefaultTimeout(5000);
  const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',base=`${computer}/api/uw/codex/sessions/${thread}/documents`;
  const preview=`/api/uw/codex/sessions/${thread}/documents/${saved?'':'previews/'}${id}`,sources:unknown[]=[];
  const pages=Array.from({length:24},(_,i)=>({page:i+1,width:640,height:800}));
  const image=await sharp({create:{width:32,height:40,channels:3,background:'white'}}).png().toBuffer();
  const document={id,threadId:thread,kind:'pdf',name:'report draft.pdf',revision:0,pageCount:pages.length,marks:[],comments:[],downloadUrl:preview+'/download?revision=0'};
  await page.route('**/api/**',route=>{
   const req=route.request(),path=new URL(req.url()).pathname,json=(body:unknown)=>route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
   if(path===base+'/resolve')return json({document:saved?{...document,documentFormat:'ink-v1'}:null});
   if(path===base+'/preview'){sources.push(req.postDataJSON());return json(document);}
   if(path===computer+preview+'/page-sizes')return json({pages});
   const match=/\/pages\/(\d+)(\/image)?$/.exec(path);
   if(match&&path.startsWith(computer+preview))return match[2]?route.fulfill({contentType:'image/png',body:image}):json({...pages[Number(match[1])-1],blocks:[],imageUrl:preview+'/pages/'+match[1]+'/image?revision=0'});
   return route.fulfill({status:404,body:'{}',contentType:'application/json'});
  });
  const fixture=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?pdf-citations=1`;
  await page.goto(fixture+(cloud?'&markdown-citations=1&computer='+encodeURIComponent(computer):''));
  const link=page.getByRole('button',{name:cloud?'云端 PDF，第 20 页':'本地 PDF，第 19 页',exact:true});
  await link.waitFor();
  expect(sources).toEqual([]);
  await link.click();
  const dialog=page.getByRole('dialog',{name:'文件预览：report draft.pdf',exact:true});
  const shown=(number:number)=>expect.poll(()=>dialog.locator(`[data-document-page="${number}"]`).evaluate(node=>{
   const bounds=node.closest('[aria-label="文件连续阅读区"]')!.getBoundingClientRect();
   return Math.abs(node.getBoundingClientRect().top-bounds.top)<30;
  })).toBe(true);
  await shown(cloud?20:19);
  expect(await dialog.getByRole('spinbutton',{name:'预览页码'}).inputValue()).toBe(cloud?'20':'19');
  if(cloud){
   await page.getByRole('button',{name:'云端 PDF，第 19 页',exact:true}).dispatchEvent('click');
   await shown(19);expect(await page.getByRole('dialog').count()).toBe(1);
   expect(await dialog.getByRole('link',{name:'在浏览器打开原链接'}).getAttribute('href')).toBe('https://arxiv.org/pdf/2401.01234#page=19');
   await dialog.getByRole('button',{name:'关闭文件预览',exact:true}).click();
   await page.getByRole('button',{name:'本地 PDF，第 19 页',exact:true}).click();
   await shown(19);
  }
  expect(sources).toEqual(saved?[]:[...(cloud?[{url:'https://arxiv.org/pdf/2401.01234'}]:[]),{path:'/tmp/report draft.pdf'}]);
 }finally{await browser.close();await server.close();}
},30000);

it('keeps directory tables readable and authenticated images loaded on narrow phones',async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),errors:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));
    const image=await sharp({create:{width:200,height:140,channels:3,background:'#397466'}}).png().toBuffer();
    await page.route('**/api/session-images/fixture',route=>route.fulfill({contentType:'image/png',body:image}));
    await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?mobile-media=1`);
    const table=page.getByRole('region',{name:'消息表格'}),picture=page.getByRole('img',{name:'示例图片',exact:true});
    await table.waitFor();
    await expect.poll(()=>picture.evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(200);
    expect(await picture.getAttribute('src')).toMatch(/^blob:/);
    for(const width of [390,320]){
      await page.setViewportSize({width,height:844});
      expect(await table.locator('code').innerText()).toBe('/Users/demo/Developer/mac-butler-merged-build');
      expect(await table.locator('.uw-pdf-card').count()).toBe(0);
      const file=table.getByRole('button',{name:/阅读报告/});
      await file.scrollIntoViewIfNeeded();
      expect(await file.evaluate(element=>{const r=element.getBoundingClientRect();return element.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
      expect((await file.boundingBox())!.height).toBeLessThan(80);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    }
    await page.evaluate(()=>window.addEventListener('butler-file-preview-open',event=>{(window as any).previewSource=(event as CustomEvent).detail.source;}));
    await table.getByRole('button',{name:/阅读报告/}).click();
    await expect.poll(()=>page.evaluate(()=>(window as any).previewSource)).toEqual({path:'/tmp/report.pdf'});
    expect(errors).toEqual([]);
  }finally{await browser.close();await server.close();}
},30000);

it.each(['','/computers/33333333-3333-4333-8333-333333333333'])('opens the same editor from the session card in computer scope %s',async computer=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}}),errors:string[]=[],requests:Array<{path:string;method:string;body:any}>=[];
    page.setDefaultTimeout(5000);page.setDefaultNavigationTimeout(15000);
    page.on('pageerror',error=>{errors.push(error.message);console.error('Preview fixture:',error.message);});
    const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
    const base=`/api/uw/codex/sessions/${thread}/documents`,doc={id,threadId:thread,name:'report.pdf',kind:'pdf',pageCount:1,revision:2,sourcePath:'/tmp/report.pdf',sourceKey:'asset',latestSourceId:id,downloadUrl:`${base}/${id}/download?revision=2`,marks:[],comments:[]};
    const image=await sharp({create:{width:200,height:280,channels:3,background:'#f5f5f0'}}).png().toBuffer();
    let member=true,lookupFails=false;
    await page.route('**/api/**',async route=>{
      const request=route.request(),url=new URL(request.url()),body=request.method()==='POST'?request.postDataJSON():null;
      requests.push({path:url.pathname,method:request.method(),body});
      const pathname=url.pathname.slice(computer.length);
      const json=(value:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
      if(pathname.endsWith('/artifacts'))return json({items:[{id:'preview',sourceItemId:'answer',name:'report.pdf',sourceLabel:'PDF',pageCount:1,pages:[{page:1,url:'/api/uw/pdf/token/page/1'}],originalUrl:'/api/uw/pdf/token/original'}]});
      if(pathname.endsWith('/interactions'))return json({threadId:thread,items:[],questionHistory:[],supported:true});
      if(pathname.endsWith('/resolve'))return lookupFails?json({error:'暂时无法核对文件'},503):json({document:member?doc:null});
      if(pathname===base+'/preview')return json({...doc,revision:0,downloadUrl:`${base}/previews/${id}/download?revision=0`});
      if(pathname.endsWith('/page-sizes'))return json({pages:[{page:1,width:200,height:280}]});
      if(/\/pages\/1$/.test(pathname))return json({page:1,width:200,height:280,blocks:[],imageUrl:pathname+'/image'+url.search});
      if(pathname.endsWith('/image')||pathname==='/api/uw/pdf/token/page/1')return route.fulfill({contentType:'image/png',body:image});
      if(pathname===base+'/'+id)return json(doc);
      if(pathname===base||pathname.endsWith('/refresh'))return json({items:[doc]});
      return json({error:'Unexpected test request'},404);
    });
    await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?computer=${encodeURIComponent(computer)}`);
    const history=page.locator('.uw-history');
    // Wait for fixture initialization before applying the interaction assertions.
    await history.locator('.uw-pdf-card').waitFor({state:'visible',timeout:15000});
    await expect.poll(()=>history.locator('.uw-pdf-card').count()).toBe(1);
    await expect.poll(()=>history.locator('img').count()).toBe(1);
    expect(await history.locator('.message-artifact-link').count()).toBe(0);
    expect(await history.getByRole('button',{name:/加入 Magic Space/}).count()).toBe(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await history.getByRole('button',{name:'阅读 report.pdf',exact:true}).click();
    const editor=page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true});
    await editor.getByRole('button',{name:'高亮',exact:true}).waitFor();
    expect(await editor.getByRole('button',{name:'发给 Codex',exact:true}).isVisible()).toBe(true);
    expect(requests.find(value=>value.path.endsWith('/resolve'))?.body).toEqual({path:'/tmp/report.pdf'});
    expect(requests.some(value=>value.method==='POST'&&/\/(preview|open|membership)$/.test(value.path))).toBe(false);
    const controls=await editor.locator('button').allTextContents();
    await editor.getByRole('button',{name:'关闭文件编辑器'}).click();
    await page.getByRole('button',{name:'在 Magic Space 阅读并标注 report.pdf',exact:true}).click();
    await editor.getByRole('button',{name:'高亮',exact:true}).waitFor();
    expect(await editor.locator('button').allTextContents()).toEqual(controls);
    await editor.getByRole('button',{name:'关闭文件编辑器'}).click();
    member=false;
    await history.getByRole('button',{name:'阅读 report.pdf',exact:true}).click();
    const preview=page.getByRole('dialog',{name:'文件预览：report.pdf',exact:true});
    await preview.getByRole('button',{name:'加入 Magic Space',exact:true}).waitFor();
    await preview.getByRole('button',{name:'关闭文件预览'}).click();
    lookupFails=true;
    await history.getByRole('button',{name:'阅读 report.pdf',exact:true}).click();
    await page.getByRole('button',{name:'刷新文件'}).waitFor();
    expect(await page.getByRole('dialog').getByRole('button',{name:'加入 Magic Space',exact:true}).isDisabled()).toBe(true);
    expect(requests.every(request=>request.path.startsWith(`${computer}/api/`))).toBe(true);
    expect(errors).toEqual([]);
  }finally{await browser.close();await server.close();}
},30000);


it.each([false,true])('opens a source link at a line as safe read-only text (already in M: %s)',async member=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(4000);page.setDefaultNavigationTimeout(15000);
  const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',base=`/api/uw/codex/sessions/${thread}/documents`,sources:unknown[]=[],calls:string[]=[];
  const doc={id,threadId:thread,name:'service.ts',kind:'file',pageCount:0,revision:0,sourcePath:'/tmp/service.ts',sourceKey:'source',latestSourceId:id,downloadUrl:base+'/'+id+'/download?revision=0'};
  const text='export const message = "中文源码";\n// <script>window.sourceExecuted=true</script>\n';
  await page.route('**/api/**',route=>{
   const request=route.request(),path=new URL(request.url()).pathname,json=(body:unknown)=>route.fulfill({contentType:'application/json',body:JSON.stringify(body)});calls.push(request.method()+' '+path);
   if(path===base+'/resolve'||path===base+'/preview')sources.push(request.postDataJSON());
   if(path===base+'/resolve')return json({document:member?doc:null});
   if(path===base+'/preview')return json({...doc,textKind:'txt',downloadUrl:base+'/previews/'+id+'/download?revision=0'});
   if(path===base+'/previews/'+id+'/text')return json({threadId:thread,documentId:id,kind:'txt',revision:0,text,encoding:'UTF-8'});
   return route.fulfill({status:404,contentType:'application/json',body:'{}'});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?receipt-check=1&source-link=${encodeURIComponent('/tmp/service.ts:224')}`);
  await page.getByRole('button',{name:/阅读 service.ts/}).click();
  const content=page.getByRole('region',{name:'代码查看器'}).locator('.cm-content');await content.waitFor();
  expect(sources).toEqual([{path:'/tmp/service.ts'},member?{url:base+'/'+id+'/download?revision=0'}:{path:'/tmp/service.ts'}]);
  if(member)expect(await page.getByRole('button',{name:'已在 Magic Space',exact:true}).isDisabled()).toBe(true);
  expect((await content.locator('.cm-line').allTextContents()).join('\n')).toBe(text);expect(await content.getAttribute('contenteditable')).toBe('false');
  expect(await content.locator('script,img').count()).toBe(0);expect(await page.evaluate(()=>(window as any).sourceExecuted)).toBeUndefined();
  expect(await content.getAttribute('aria-readonly')).toBe('true');expect(await page.locator('textarea,[contenteditable=true]').count()).toBe(0);expect(await page.getByRole('button',{name:'保存新版本'}).count()).toBe(0);
  expect(calls.filter(call=>!['GET /api/workspace/directory','GET /api/codex-server'].includes(call))).toEqual(['POST '+base+'/resolve','POST '+base+'/preview','GET '+base+'/previews/'+id+'/text']);
  expect(await page.evaluate(()=>(window as any).linkFixture.pending())).toEqual([]);
  for(const width of [390,1100]){await page.setViewportSize({width,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
 }finally{await browser.close();await server.close();}
},30000);

it('keeps the file and application usable as plain text when the code viewer chunk cannot load',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(8000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',base=`/api/uw/codex/sessions/${thread}/documents`,text='export const message = "still readable";';
  await page.route('**/src/client/CodeFileViewer.tsx*',route=>route.abort('failed'));
  await page.route('**/api/**',route=>{const path=new URL(route.request().url()).pathname,json=(body:unknown)=>route.fulfill({contentType:'application/json',body:JSON.stringify(body)});if(path===base+'/resolve')return json({document:null});if(path===base+'/preview')return json({id,threadId:thread,name:'service.ts',kind:'file',textKind:'txt',pageCount:0,revision:0,sourcePath:'',downloadUrl:base+'/previews/'+id+'/download?revision=0'});if(path.endsWith('/text'))return json({threadId:thread,documentId:id,revision:0,kind:'txt',text,encoding:'UTF-8'});return json({});});
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?receipt-check=1&source-link=${encodeURIComponent('/tmp/service.ts')}`);await page.getByRole('button',{name:/阅读 service.ts/}).click();
  await page.getByText('代码查看器暂不可用，已切换为纯文本。',{exact:true}).waitFor();expect(await page.locator('.text-file-preview pre').innerText()).toBe(text);expect(errors).toEqual([]);await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();expect(await page.getByRole('button',{name:/阅读 service.ts/}).count()).toBe(1);
 }finally{await browser.close();await server.close();}
},30000);

it.each(['desktop','phone'])('opens file location on %s, keeping preview and the host file manager independent',async device=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const phone=device==='phone',page=await browser.newPage({hasTouch:phone,isMobile:phone,viewport:{width:phone?390:950,height:800}});
  page.setDefaultTimeout(6000);
  const paths:string[]=[],reveals:string[]=[],other:string[]=[];
  await page.route('**/api/**',route=>{
   const {pathname}=new URL(route.request().url());
   let result:unknown={};
   if(pathname.endsWith('/documents/location')){paths.push(route.request().postDataJSON().path);result={path:'/private/tmp/SKILL.md'};}
   else if(pathname.endsWith('/host/files/reveal'))reveals.push(route.request().postDataJSON().path);
   else other.push(pathname);
   return route.fulfill({contentType:'application/json',body:JSON.stringify(result)});
  });
  const mode=phone?'&computer=/computers/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa':'';
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?text-preview=md${mode}`);
  const file=page.getByRole('button',{name:'阅读 SKILL.md'});
  if(phone){
   const cdp=await page.context().newCDPSession(page),box=await file.boundingBox();expect(box).toBeTruthy();
   const x=box!.x+20,y=box!.y+14;
   const touch=(type:string,points:{x:number;y:number}[])=>cdp.send('Input.dispatchTouchEvent',{type:type as 'touchStart'|'touchEnd'|'touchMove',touchPoints:points});
   await touch('touchStart',[{x,y}]);await touch('touchMove',[{x,y:y+25}]);await touch('touchEnd',[]);
   await page.waitForTimeout(550);expect(await page.getByRole('dialog',{name:'文件位置'}).count()).toBe(0);
   await touch('touchStart',[{x,y}]);await page.getByRole('button',{name:'查看文件位置'}).waitFor();await touch('touchEnd',[]);
  }else await file.click({button:'right'});
  expect(paths).toEqual([]);await page.getByRole('button',{name:'查看文件位置'}).click();
  await page.getByText('/private/tmp/SKILL.md',{exact:true}).waitFor();
  expect(paths).toEqual(['/tmp/SKILL.md']);
  if(phone){expect(await page.getByRole('button',{name:'在文件管理器中定位'}).count()).toBe(0);await page.getByLabel('关闭文件位置').click();}
  else {expect(await page.getByRole('button',{name:'在文件管理器中定位'}).isVisible()).toBe(true);await page.getByText('/private/tmp/SKILL.md',{exact:true}).click();expect(reveals).toEqual(['/private/tmp/SKILL.md']);}
  expect(other.filter(path=>/\/documents\/(preview|resolve|open|upload)$/.test(path))).toEqual([]);
 }finally{await browser.close();await server.close();}
},35000);

it('reads a PowerPoint attachment from the message and retries conversion without importing or editing',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(6000);page.setDefaultNavigationTimeout(15000);
  const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',base=`/api/uw/codex/sessions/${thread}/documents`;
  const source='/tmp/会议 幻灯片.ppt',name='会议 幻灯片.ppt',preview=base+'/previews/'+id;
  const size={page:1,width:800,height:450},image=await sharp({create:{width:32,height:18,channels:3,background:'navy'}}).png().toBuffer();
  const meta={id,threadId:thread,name,revision:0,sourcePath:'',downloadUrl:preview+'/download?revision=0',originalDownloadUrl:preview+'/original/download'};
  const posts:Array<[string,unknown]>=[];let converted=false;
  await page.route('**/api/**',route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()!=='GET'&&path.startsWith(base))posts.push([path,req.postDataJSON()]);
    if(path===base+'/resolve')return route.fulfill({json:{document:null}});
    if(path===base+'/preview')return route.fulfill({json:converted?{...meta,kind:'pdf',originalKind:'ppt',pageCount:1}:{...meta,kind:'file',pageCount:0}});
    if(path===preview+'/page-sizes')return route.fulfill({json:{pages:[size]}});
    if(path===preview+'/pages/1')return route.fulfill({json:{...size,blocks:[],imageUrl:preview+'/pages/1/image?revision=0'}});
    if(path===preview+'/pages/1/image')return route.fulfill({contentType:'image/png',body:image});
    return route.fulfill({status:404,json:{error:'Unexpected preview request'}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?receipt-check=1&source-link=${encodeURIComponent(source)}`);
  const card=page.getByRole('button',{name:'阅读 '+name,exact:true});
  await card.waitFor();expect(posts).toEqual([]);await card.click();
  const dialog=page.getByRole('dialog',{name:'文件预览：'+name,exact:true});
  await dialog.getByText('未能生成 PowerPoint 预览。',{exact:false}).waitFor();
  expect(await dialog.getByRole('button',{name:'下载原文件',exact:true}).isEnabled()).toBe(true);
  converted=true;await dialog.getByRole('button',{name:'重新打开预览',exact:true}).click();
  const slide=dialog.getByRole('img',{name:name+' 第 1 页',exact:true});await slide.waitFor();
  await expect.poll(()=>slide.evaluate(node=>(node as HTMLImageElement).naturalWidth)).toBe(32);
  expect(await dialog.getByRole('button',{name:'下载原文件',exact:true}).isEnabled()).toBe(true);
  expect(await dialog.getByRole('button',{name:'加入 Magic Space',exact:true}).isEnabled()).toBe(true);
  expect(await dialog.getByRole('button',{name:/保存|编辑内容|编辑文字/}).count()).toBe(0);
  const actions=[[base+'/resolve',{path:source}],[base+'/preview',{path:source}]];
  expect(posts).toEqual([...actions,...actions]);
  expect(await page.evaluate(()=>(window as any).linkFixture.pending())).toEqual([]);
 }finally{await browser.close();await server.close();}
},30000);
