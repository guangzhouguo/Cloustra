import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {existsSync,readFileSync} from 'node:fs';
import {visualizationAssetHeaders} from '../src/server/visualization-assets';

const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
const runner='/tools/visualization/1/index.html';
const html=`<!doctype html><html lang="zh-CN"><head><style>body{margin:0}</style></head><body>
<button>下一页</button><script>
try{parent.document.body.dataset.leak="yes"}catch{document.querySelector('button').onclick=e=>e.target.textContent="第二页"}
fetch('/api/should-not-run').catch(()=>{});
</script></body></html>`;
for(const [engine,managed] of [[chromium,false],[webkit,true]] as const){
 it.skipIf(managed&&!existsSync(webkit.executablePath()))(`opens interactive HTML in ${managed?'Magic Space':'the conversation'} and switches to source without granting host access`,async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
  const browser=await engine.launch({headless:true,...(managed?{}:{channel:'chrome'})});
  try{
   const page=await browser.newPage({viewport:{width:managed?390:1250,height:800}});page.setDefaultTimeout(6000);
   const base=`/api/uw/codex/sessions/${thread}/documents`,path=base+(managed?'/':'/previews/')+id,name=managed?'demo.HTM':'demo.html';
   const doc={id,threadId:thread,name,kind:'file',textKind:'txt',textEditing:managed,pageCount:0,revision:0,sourcePath:'/tmp/'+name,downloadUrl:path+'/download?revision=0'};
   const requests:string[]=[];
   await page.route('**'+runner,route=>route.fulfill({contentType:'text/html',headers:visualizationAssetHeaders(runner)!,body:readFileSync('public'+runner)}));
   await page.route('**/api/**',route=>{
    const url=new URL(route.request().url()),p=url.pathname;requests.push(p);
    if(p===base+'/resolve')return route.fulfill({json:{document:null}});
    if(p===base+'/preview'||p===path)return route.fulfill({json:doc});
    if(p===path+'/text'){
     const offset=Number(url.searchParams.get('offset')),split=!managed&&!offset;
     return route.fulfill({json:{threadId:thread,documentId:id,kind:'txt',revision:0,encoding:'UTF-8',text:html.slice(offset,split?15:undefined),offset,totalBytes:Buffer.byteLength(html),nextOffset:split?15:undefined}});
    }
    return route.fulfill({status:404,json:{}});
   });
   const fixture=managed?'document-history.html':'session-file-preview.html?receipt-check=1&source-link='+encodeURIComponent('/tmp/'+name);
   await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/${fixture}`);
   await page.getByRole('button',{name:managed?'打开文档':/阅读 demo.html/}).click();
   const frame=page.frameLocator('iframe[title="HTML 网页预览"]');
   await frame.getByRole('button',{name:'下一页'}).click();
   await frame.getByRole('button',{name:'第二页'}).waitFor();
   expect(await page.locator('body').getAttribute('data-leak')).toBeNull();
   expect(requests).not.toContain('/api/should-not-run');
   await page.getByRole('button',{name:'源码',exact:true}).click();
   const code=page.locator('.cm-content');await code.waitFor();
   expect(await code.getAttribute('contenteditable')).toBe(String(managed));
   expect(await code.innerText()).toContain('<!doctype html>');
   if(managed)await code.fill('<button>未保存的修改</button>');
   await page.getByRole('button',{name:'网页',exact:true}).click();
   await frame.getByRole('button',{name:managed?'未保存的修改':'下一页'}).waitFor();
   if(managed)await page.getByRole('button',{name:'保存新版本'}).waitFor();
   expect(requests.filter(p=>p===path+'/text')).toHaveLength(managed?1:2);
  }finally{await browser.close();await server.close();}
 },30000);
}
