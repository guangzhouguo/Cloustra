import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,type Browser,type Locator,type Page,type Route} from 'playwright-core';
import {createServer,type ViteDevServer} from 'vite';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {FILE_TYPES,fileFormat,fileManagerSettings,type FileManagerSettings,type ManagedFile} from '../src/shared/file-manager';
import {bookmarkReference,fileUse,libraryDraft} from '../src/shared/host-library';

let cache:string,origin:string,vite:ViteDevServer,browser:Browser;
beforeAll(async()=>{
 cache=await mkdtemp(join(tmpdir(),'mspace-file-center-'));
 vite=await createServer({cacheDir:cache,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 await vite.listen();
 origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{
 await browser?.close();await vite?.close();
 if(cache)await rm(cache,{recursive:true,force:true,maxRetries:3});
});

const threadId='435d5000-fb76-4e01-aaaa-26416c3e0980';
const preview='Meet at the lake at 09:00.';
async function openCenter(page:Page,english=false){
 await page.goto(origin+'/tests/fixtures/host-file-center.html?mspace='+threadId+(english?'&language=en':''));
 const label=english?'File Center':'文件中心';
 const open=()=>page.getByRole('button',{name:label,exact:true}).click();
 await open();
 const center=page.getByRole('region',{name:label,exact:true});
 const button=(name:string)=>center.getByRole('button',{name,exact:true});
 return {center,button,open};
}

async function mount(page:Page,english=false){
 const title=english?'Hangzhou itinerary':'杭州行程规划';
 const names=english
  ?['Itinerary.md','Trip budget.csv','Hotel shortlist.pdf','West Lake.png','Visitor list.docx','itinerary-cache.json']
  :['行程清单.md','西湖游览预算.csv','杭州住宿建议.pdf','西湖步行路线.png','访客名单.docx','itinerary-cache.json'];
 const files:ManagedFile[]=names.map((name,i)=>{
  const key=String(i+1).repeat(64);
  return {id:'agent:'+key,key,name,threadId,sourcePath:'/travel/'+name,available:true,type:fileFormat(name),apps:[],
   updatedAt:new Date(Date.now()-(i+1)*45*60000).toISOString(),size:[3584,18254,1468093,482916,152312,258][i],
   fileVersion:key,inSpace:false,favorite:false,...(i===5?{processFile:true}:{delivered:true})};
 });
 const queries:URLSearchParams[]=[],added:string[]=[],used:string[]=[],errors:string[]=[];
 const settings:FileManagerSettings={revision:1,pins:['safari'],collections:[]};
 const documents:Array<{threadId:string;id:string;name:string;kind:string;revision:number;pageCount:number;updatedAt:string}>=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/**',async route=>{
  const req=route.request(),{pathname,searchParams:p}=new URL(req.url());
  const docs='/api/uw/codex/sessions/'+threadId+'/documents';
  if(pathname==='/api/onlyoffice/status')return route.fulfill({json:{configured:false,available:false}});
  if(pathname===docs||pathname===docs+'/refresh')return route.fulfill({json:{items:documents}});
  if(pathname==='/api/files/sessions'){
   queries.push(p);
   const source=p.get('center'),picker=p.get('picker');
   const collection=settings.collections.find(c=>c.id===p.get('collection'));
   const matched=files.filter(file=>(!collection||collection.included.includes(file.key))&&(source!=='favorites'||file.favorite)&&(source!=='recent'||file.lastUsed)
    &&(!p.get('format')||p.get('format')===file.type)&&file.name.includes(p.get('q')??''));
   const visible=(file:ManagedFile)=>picker!=='normal'||!file.processFile;
   const items=matched.filter(visible);
   const types=FILE_TYPES.map(([id])=>({id,count:files.filter(file=>visible(file)&&(id==='all'||file.type===id)).length}));
   return route.fulfill({json:{picker,processCount:matched.length-items.length,items,total:items.length,nextOffset:null,
    ...(p.has('projectOf')?{projectOf:p.get('projectOf')}:{}),
    sessions:[{threadId,title,count:items.length}],settings,
    types,apps:[],collections:[],discoveryAvailable:true}});
  }
  if(pathname==='/api/files')return route.fulfill({json:{items:[],draftAttachments:true,nextOffset:null,breadcrumbs:[],counts:{},total:0}});
  if(pathname==='/api/files/session-download'&&p.get('id')===files[0].id&&p.get('version')===files[0].fileVersion){
   return route.fulfill({body:preview,contentType:'text/plain'});
  }
  if(req.method()==='POST'){
   const body=req.postDataJSON();
   if(pathname===docs+'/manager/settings'){
    const next=fileManagerSettings.parse(body);
    settings.collections=next.collections;
    settings.revision++;
    return route.fulfill({json:settings});
   }
   if(pathname==='/api/files/bookmark'){
    const input=bookmarkReference.parse(body);
    files.find(file=>file.id===input.id)!.favorite=input.enabled;
    return route.fulfill({json:{items:[]}});
   }
   if(pathname==='/api/files/used'){
    const input=fileUse.parse(body);
    files.find(file=>file.id===input.id)!.lastUsed=new Date().toISOString();
    used.push(input.id);
    return route.fulfill({json:{ok:true}});
   }
   if(pathname==='/api/files/space'){
    const input=libraryDraft.parse(body),source=input.source;
    const file=files.find(file=>source.kind==='session'&&source.id===file.id&&source.version===file.fileVersion);
    if(file&&input.threadId===threadId){
     added.push(file.id);file.inSpace=true;
     const document={threadId,id:crypto.randomUUID(),name:file.name,kind:'file',revision:0,pageCount:0,updatedAt:new Date().toISOString()};
     documents.push(document);
     return route.fulfill({json:{threadId,document}});
    }
   }
  }
  errors.push(req.method()+' '+pathname);
  return route.fulfill({status:400,json:{error:'Unexpected request'}});
 });
 const {center,button,open}=await openCenter(page,english);
 await button((english?'Preview file ':'预览文件 ')+files[0].name).waitFor();
 expect(Object.fromEntries(queries[0])).toMatchObject({center:'sessions',fileOrigin:'sessions',owner:threadId,picker:'normal'});
 expect(await center.getByRole('heading').allTextContents()).toEqual([(english?'M Space':'M 空间')+' · '+title]);
 expect(await button(english?'Current chat':'当前会话').getAttribute('aria-pressed')).toBe('true');
 expect(await center.getByRole('checkbox').count()).toBe(0);
 expect(await center.getByText(files[5].name,{exact:true}).count()).toBe(0);
 expect(used).toEqual([]);
 await checkWidth(center);
 return {files,queries,added,used,errors,center,button,open,settings};
}

async function checkWidth(center:Locator){
 expect(await center.evaluate(element=>{
  const box=element.getBoundingClientRect();
  return box.left>=-1&&box.right<=innerWidth+1&&element.scrollWidth<=element.clientWidth+1
   &&[...element.querySelectorAll('button,input[type=search]')].every(control=>{
    const rect=control.getBoundingClientRect();
    return !rect.width||rect.left>=box.left-1&&rect.right<=box.right+1;
   });
 })).toBe(true);
}
async function screenshot(page:Page,name:string){
 const dir=process.env.BUTLER_TEST_ARTIFACTS;
 if(dir)await page.screenshot({path:join(dir,'mspace-'+page.viewportSize()!.width+'-'+name+'.png'),animations:'disabled'});
}

async function mockFileReads(page:Page,read:(route:Route,sessions:boolean,p:URLSearchParams)=>Promise<void>){
 const errors:string[]=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/**',route=>{
  const {pathname,searchParams}=new URL(route.request().url());
  const docs='/api/uw/codex/sessions/'+threadId+'/documents';
  if(pathname==='/api/onlyoffice/status')return route.fulfill({json:{configured:false,available:false}});
  if(pathname===docs||pathname===docs+'/refresh')return route.fulfill({json:{items:[]}});
  if(pathname==='/api/files/sessions'||pathname==='/api/files')return read(route,pathname==='/api/files/sessions',searchParams);
  errors.push(pathname);
  return route.fulfill({status:404,json:{error:'Unexpected request'}});
 });
 return errors;
}

it.each([1360,390])('browses the current chat, recents and favorites on a strict 1.2.221 host at %i px',async width=>{
 const english=width<500;
 const page=await browser.newPage({viewport:{width,height:english?844:900},isMobile:english,hasTouch:english});
 page.setDefaultTimeout(9000);
 const other='ff06818b-aaa6-4982-88d8-dd67749645d0';
 const queries:URLSearchParams[]=[];
 const time='2026-12-01T09:00:00.000Z';
 const plan:ManagedFile={threadId,id:'agent:'+'1'.repeat(64),key:'1'.repeat(64),name:'行程清单.md',
  sourcePath:'/travel/行程清单.md',type:'document',apps:[],size:512,fileVersion:'1'.repeat(64),
  available:true,updatedAt:time,favorite:true};
 const foreign={...plan,threadId:other,id:'agent:'+'2'.repeat(64),key:'2'.repeat(64),name:'其他会话.md',sourcePath:'/other/其他会话.md',favorite:false};
 try{
  const errors=await mockFileReads(page,(route,sessions,p)=>{
   if(sessions)queries.push(p);
   // The 1.2.221 contracts reject unknown query keys. Neither response echoes picker.
   const allowed=sessions?['center','mspace','owner','projectOf','format','q','offset']:['view','format','pick','parentId','q','offset'];
   if([...p.keys()].some(key=>!allowed.includes(key))||sessions&&!['sessions','office','recent','favorites'].includes(p.get('center')??'')){
    return route.fulfill({status:400,json:{error:'请求参数不正确。'}});
   }
   if(sessions){
    const source=p.get('center');
    // Deliberately include a second owner to exercise the client-side boundary as well.
    const items=source==='favorites'?[plan]:source==='recent'?[{...foreign,lastUsed:'2026-12-02T09:00:00.000Z'},plan]:[plan,foreign];
    return route.fulfill({json:{items,total:items.length,nextOffset:null,settings:{revision:1,pins:[],collections:[]},
     sessions:[{threadId,count:1},{threadId:other,count:1}],types:[],apps:[],collections:[],discoveryAvailable:true}});
   }
   const recent=p.get('view')==='recent';
   return route.fulfill({json:{items:[{id:'c94a58cb-c865-4417-af71-c580c7470de2',kind:'file',category:'file',revision:1,
    name:recent?'最近的文件.pdf':'收藏的文件.pdf',size:1024,updatedAt:time,favorite:!recent,...(recent?{lastUsed:time}:{})}],
    draftAttachments:true,nextOffset:null,breadcrumbs:[],counts:{},total:1}});
  });
  const {center,button}=await openCenter(page,english);
  const previewFile=(name:string)=>button((english?'Preview file ':'预览文件 ')+name);
  const alert=center.getByRole('alert');
  await previewFile(plan.name).or(alert).waitFor();
  expect(await alert.allTextContents()).toEqual([]);
  expect(await button((english?'Add ':'加入 ')+plan.name).isEnabled()).toBe(true);
  expect(await previewFile(foreign.name).count()).toBe(0);
  await center.getByText(english?'This host does not separate intermediate files. Recent activity may be incomplete.':'旧版主机未区分过程文件，最近使用记录可能不完整。',{exact:true}).waitFor();
  await checkWidth(center);
  expect(queries.map(p=>Object.fromEntries(p))).toEqual([
   expect.objectContaining({center:'sessions',owner:threadId,picker:'normal',fileOrigin:'sessions'}),
   expect.objectContaining({center:'sessions',owner:threadId}),
  ]);
  for(const source of ['recent','favorites']){
   const recent=source==='recent';
   await button(recent?(english?'Recents':'最近使用'):(english?'Favorites':'收藏')).click();
   await previewFile(recent?'最近的文件.pdf':'收藏的文件.pdf').waitFor();
   await previewFile(recent?foreign.name:plan.name).waitFor();
   expect(queries.at(-1)?.get('center')).toBe(source);
   expect(await previewFile(recent?plan.name:foreign.name).count()).toBe(0);
   expect(await alert.allTextContents()).toEqual([]);
   await checkWidth(center);
  }
  expect(queries.filter(p=>p.has('picker'))).toHaveLength(1);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each([[403,'无权读取该会话。'],[400,'请选择有效的来源项目。'],[503,'主机繁忙。']] as const)('keeps %i errors without retrying a less specific query',async(status,error)=>{
 const page=await browser.newPage();
 page.setDefaultTimeout(9000);
 let reads=0;
 try{
  const errors=await mockFileReads(page,route=>{
   reads++;
   return route.fulfill({status,json:{error}});
  });
  const {center}=await openCenter(page);
  expect(await center.getByRole('alert').textContent()).toContain(status===503?'暂时无法读取主机文件，请重试。':error);
  expect(reads).toBe(1);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('retains the owner and query on legacy pages and validates project scope',async()=>{
 const page=await browser.newPage();
 page.setDefaultTimeout(9000);
 const queries:URLSearchParams[]=[];
 try{
  const errors=await mockFileReads(page,(route,sessions,p)=>{
   if(!sessions)return route.fulfill({status:404});
   queries.push(p);
   if(p.has('picker'))return route.fulfill({status:400,json:{error:'请求参数不正确。'}});
   const first=p.get('offset')==='0';
   return route.fulfill({json:{items:[],sessions:[],nextOffset:first?60:null,total:61,types:[]}});
  });
  const {center,button}=await openCenter(page);
  const search=center.getByRole('searchbox');
  await button('加载更多').waitFor();
  await search.fill('文稿');
  await page.waitForResponse(r=>new URL(r.url()).searchParams.get('q')==='文稿');
  await button('加载更多').click();
  await expect.poll(()=>queries.at(-1)?.get('offset')).toBe('60');
  await button('加载更多').waitFor({state:'detached'});
  expect(Object.fromEntries(queries.at(-1)!)).toEqual({q:'文稿',offset:'60',center:'sessions',owner:threadId});
  await button('更多文件来源').click();
  await button('会话文件').click();
  await center.getByRole('combobox').selectOption('project');
  await center.getByRole('alert').waitFor();
  expect(queries.at(-1)?.get('projectOf')).toBe(threadId);
  expect(await center.getByRole('alert').textContent()).toContain('请更新主机');
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each([1360,390])('browses current chat files, previews a favorite, then adds only new files at %i px',async width=>{
 const mobile=width<500;
 const page=await browser.newPage({viewport:{width,height:mobile?844:900},isMobile:mobile,hasTouch:mobile});
 page.setDefaultTimeout(9000);
 try{
  const {files:[plan,sheet,,,,processFile],queries,added,used,errors,center,button,open}=await mount(page);
  await screenshot(page,'current');
  const search=center.getByRole('searchbox');
  await search.fill('cache');
  await expect.poll(()=>queries.at(-1)?.get('q')).toBe('cache');
  await center.getByText('有 1 个匹配的过程文件',{exact:true}).waitFor();
  await button('查看匹配的过程文件').waitFor();
  await center.getByText('有 1 个匹配的过程文件',{exact:true}).waitFor();
  await screenshot(page,'hidden-match');
  expect(await button('预览文件 '+processFile.name).count()).toBe(0);
  await button('查看匹配的过程文件').click();
  await button('预览文件 '+processFile.name).waitFor();
  expect(Object.fromEntries(queries.at(-1)!)).toMatchObject({q:'cache',picker:'all'});
  await button('分类筛选').click();
  const show=center.getByRole('switch',{name:'显示过程文件',exact:true});
  expect(await show.getAttribute('aria-checked')).toBe('true');
  await show.click();
  await search.fill('');
  await button('预览文件 '+plan.name).waitFor();
  expect(queries.at(-1)?.get('picker')).toBe('normal');
  await screenshot(page,'filters');
  await button('表格').click();
  await button('预览文件 '+sheet.name).waitFor();
  expect(queries.at(-1)?.get('format')).toBe('sheet');
  expect(await button('预览文件 '+plan.name).count()).toBe(0);
  expect(used).toEqual([]);
  await button('返回 M 空间').click();
  await open();
  await button('收藏 '+plan.name).click();
  await button('取消收藏 '+plan.name).waitFor();
  const filterToProject=async(source:'favorites'|'recent')=>{
   expect(queries.at(-1)?.get('center')).toBe(source);
   expect(queries.at(-1)?.has('projectOf')).toBe(false);
   await button('分类筛选').click();
   await center.getByRole('heading',{name:'来源',exact:true}).waitFor();
   await button('本项目').click();
   await button('预览文件 '+plan.name).waitFor();
   expect(Object.fromEntries(queries.at(-1)!)).toMatchObject({center:source,fileOrigin:'sessions',projectOf:threadId});
   expect(await button('本项目').getAttribute('aria-pressed')).toBe('true');
   await checkWidth(center);
   await screenshot(page,source+'-project');
   await button('收起').click();
  };
  await button('收藏').click();
  await button('预览文件 '+plan.name).waitFor();
  await filterToProject('favorites');
  expect(await button('预览文件 '+sheet.name).count()).toBe(0);
  expect(used).toEqual([]);
  await button('预览文件 '+plan.name).click();
  await center.getByText(preview,{exact:true}).waitFor();
  await expect.poll(()=>used).toEqual([plan.id]);
  expect(added).toEqual([]);
  await screenshot(page,'preview');
  await button('返回文件列表').click();
  await button('最近使用').click();
  await button('加入 '+plan.name).waitFor();
  await filterToProject('recent');
  expect(await button('加入 '+sheet.name).count()).toBe(0);
  await button('加入 '+plan.name).click();
  const cards=page.locator('.magic-space-card-title');
  await expect.poll(()=>cards.allTextContents()).toEqual([plan.name]);
  expect(added).toEqual([plan.id]);
  await open();
  await center.getByText('已加入',{exact:true}).waitFor();
  expect(await button('加入 '+plan.name).count()).toBe(0);
  await button('多选').click();
  const select=(name:string)=>center.getByRole('checkbox',{name:'选择 '+name,exact:true});
  await select(plan.name).check();
  expect(await button('加入 M 空间（0）').isDisabled()).toBe(true);
  await select(sheet.name).check();
  await checkWidth(center);
  await screenshot(page,'multi');
  await button('加入 M 空间（1）').click();
  await expect.poll(()=>cards.allTextContents()).toHaveLength(2);
  expect((await cards.allTextContents()).sort()).toEqual([plan.name,sheet.name].sort());
  expect(added).toEqual([plan.id,sheet.id]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},45000);

it('keeps current chat, alternate sources and process filters readable in English on a 320 px phone',async()=>{
 const page=await browser.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true});
 page.setDefaultTimeout(9000);
 try{
  const {center,button,errors,added}=await mount(page,true);
  await screenshot(page,'current');
  for(const label of ['Recents','Favorites','Multi-select','Add Itinerary.md','Favorite Itinerary.md'])await button(label).waitFor();
  await button('More file sources').click();
  for(const label of ['Host folders','Categories & collections','My files','Document Space','Chat files'])await button(label).waitFor();
  await checkWidth(center);
  await screenshot(page,'sources');
  await button('Chat files').click();
  await center.getByLabel('Filter by chat',{exact:true}).waitFor();
  await button('Filter by category').click();
  await center.getByRole('switch',{name:'Show process files',exact:true}).waitFor();
  await screenshot(page,'filters');
  await button('Spreadsheets').click();
  await button('Preview file Trip budget.csv').waitFor();
  expect(await button('Preview file Itinerary.md').count()).toBe(0);
  await checkWidth(center);
  await button('Multi-select').click();
  const sheet=center.getByRole('checkbox',{name:'Select Trip budget.csv',exact:true});
  await sheet.check();
  await checkWidth(center);
  await screenshot(page,'multi');
  await button('1 selected').click();
  await center.getByRole('heading',{name:'Selected files',exact:true}).waitFor();
  expect(await button('Add to M Space (1)').isEnabled()).toBe(true);
  await page.keyboard.press('Escape');
  expect(await sheet.isChecked()).toBe(true);
  await button('Done').click();
  expect(await sheet.count()).toBe(0);
  expect(added).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('creates a category for the selected files without adding, moving or opening them',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 page.setDefaultTimeout(9000);
 try{
  const {center,button,files,settings,queries,added,used,errors}=await mount(page);
  await button('多选').click();
  for(const file of files.slice(0,2))await center.getByRole('checkbox',{name:'选择 '+file.name,exact:true}).check();
  await button('归类').click();
  await button('新建分类').click();
  await center.getByLabel('分类名称',{exact:true}).fill('出行准备');
  await button('新建并归类').click();
  await center.getByText('分类已保存，原文件未移动。',{exact:true}).waitFor();
  expect(settings.collections).toMatchObject([{name:'出行准备',mode:'manual',included:files.slice(0,2).map(file=>file.key)}]);
  await button('分类筛选').click();
  await button('出行准备').click();
  await button('预览文件 '+files[0].name).waitFor();
  expect(queries.at(-1)?.get('collection')).toBe(settings.collections[0].id);
  expect(await center.getByRole('button',{name:/^预览文件 /}).count()).toBe(2);
  expect(added).toEqual([]);
  expect(used).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);
