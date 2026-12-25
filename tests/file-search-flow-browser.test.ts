import {afterAll, beforeAll, expect, it} from 'vitest';
import type {ServerResponse} from 'node:http';
import {createServer, type ViteDevServer} from 'vite';
import {chromium, type Browser, type Page, type Route} from 'playwright-core';
import type {LibraryPage} from '../src/shared/host-library';
import type {FileSearchFeedback, FileSearchStreamEvent, SearchHit, SearchResponse, SearchStatus} from '../src/shared/unified-search';

let server: ViteDevServer, browser: Browser, origin: string;
let onStream: ((res:ServerResponse)=>void)|undefined;
beforeAll(async () => {
  server = await createServer({server: {host: '127.0.0.1', port: 0, hmr: false}, logLevel: 'silent',
    plugins:[{name:'synthetic-search-stream',configureServer(vite){
      vite.middlewares.use('/api/unified-search/query',(_req,res,next)=>{
        if(!onStream) return next();
        res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8'});
        onStream(res);
      });
    }}]});
  await server.listen();
  origin = 'http://127.0.0.1:' + (server.httpServer!.address() as {port: number}).port;
  browser = await chromium.launch({channel: process.platform === 'win32' ? 'msedge' : 'chrome', headless: true});
}, 30_000);
afterAll(async () => {
  await browser?.close();
  const http = server?.httpServer;
  if (http && 'closeAllConnections' in http) http.closeAllConnections();
  await server?.close();
}, 30_000);

const description = '想找讨论热岛效应的论文，名字里可能有 foo*bar?';
const author = '作者像是 O’Connor，版本 [v2] 或 C++';
const passage = '合成原文：街区在日落后仍保有热量 [v2]。';
const study: SearchHit = {id: 'spot-fixture', name: '热岛 foo*bar? [v2].pdf', kind: 'file', source: 'Spotlight',
  path: '/fixture/热岛 foo*bar? [v2].pdf', mtime: 1, status: '', label: '匹配片段', snippet: '合成内容：热岛效应与城市温度。',
  reasons: ['标题命中：热岛', '作者：O’Connor']};
const alternative: SearchHit = {...study, id: 'index-fixture', name: '另一项热岛研究.pdf', source: '云舱',
  path: '/fixture/另一项热岛研究.pdf', reasons: ['正文命中：热岛效应']};
const status: SearchStatus = {file_search: {spotlight: true, dsh: true, index: true}, roots: [], stats: {files: 2},
  scan: {running: false}, semantic: {status: 'ready'}, settings: {deepseek_configured: true, share_content_snippets: false},
  knowledge: {enabled: true, include_codex: false, counts: {}, state: {running: false, phase: '', error: null}, sources: []}};
const feedback: FileSearchFeedback = {rounds:[
  {round:1,terms:['heat island'],candidates:1,coverage:{spotlight:'partial',index:'complete'},decision:'weak_matches',names:['第一轮合成候选.pdf']},
  {round:2,terms:['urban temperature'],candidates:2,coverage:{spotlight:'complete',index:'complete'},decision:'specific_match',names:[alternative.name,study.name],
    progress:{compared:1,retained:0,strongerTitle:true,coverageImproved:true},
    evidence:{total:2,uniqueNames:2,clues:[{term:'urban temperature',titlePhrase:2,snippetPhrase:0,indexOnly:0}],top:[
      {title:[0],core:[0],whole:[0],snippet:[],index:[],reference:false},
      {title:[0],snippet:[],index:[],reference:false},
    ]}},
],stop:'satisfied'};

async function mockHost(page: Page, review?: FileSearchFeedback, fileResults=[alternative,study]) {
  const queries: Record<string, unknown>[] = [], details: string[] = [], actions: string[] = [];
  const shell: Record<string, unknown> = {
    '/api/bootstrap': {csrfToken: 'synthetic-token', settings: {model: 'fixture', baseUrl: 'https://provider.invalid', credentialConfigured: true, runtime: 'fixture'},
      system: {hostname: 'Fixture Mac', platform: 'darwin', architecture: 'arm64', uptimeSeconds: 1, cpuCount: 2, loadAverage: [0],
        totalMemory: 1024, freeMemory: 512, appRoot: '/fixture', observedAt: ''}, adapters: [], messages: [], tasks: []},
    '/api/mobile/access': {mode: 'local', paired: true, enabled: true},
    '/api/host/capabilities': {observedAt: '', checking: false, archivedConnections: 0, features: []},
    '/api/workspace/directory': {projects: [], sessions: [], observedAt: '', sync: {available: true, note: ''}},
    '/api/orchestration/overview': {tasks: []},
    '/api/files': {items: [], breadcrumbs: [], total: 0, nextOffset: null, counts: {files: 0, photos: 0, backups: 0, trash: 0}, uploadLimit: 1024} satisfies LibraryPage,
    '/api/unified-search/status': review ? {...status,file_search:{...status.file_search,backend:'butler-index',feedback:true}} : status,
  };
  await page.route('**/api/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === '/api/unified-search/query' && request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      queries.push(body);
      const results = body.previous_query ? [study] : fileResults;
      const reply: SearchResponse = {results, message: '检索完成', warnings: [], duration_ms: 20, used_deepseek: !!body.use_dsh,
        file_search: {planner: body.use_dsh ? 'dsh' : 'local', variants: body.use_dsh ? ['urban heat island'] : [], spotlight: !!body.use_spotlight, coverage: {spotlight: body.use_spotlight ? 'partial' : 'disabled', index:'complete'},
          ...(review && body.use_feedback === true ? {feedback:review} : {})}};
      return route.fulfill({json: reply});
    }
    if (path === '/api/unified-search/files/' + study.id) {
      details.push(path);
      return route.fulfill({json: {path: study.path, chunks: [{label: '第 2 页', text: passage}]}});
    }
    if ([`/api/unified-search/files/${study.id}/open`,`/api/unified-search/files/${study.id}/reveal`].includes(path) && request.method() === 'POST') {
      actions.push(path);
      return route.fulfill({json: {ok: true}});
    }
    if (path.startsWith('/api/unified-search/') && !(path in shell)) {
      return route.fulfill({status: 404, json: {error: '未声明的合成检索请求'}});
    }
    return route.fulfill({json: shell[path] ?? {csrfToken: 'synthetic-token', computers: [], devices: [], items: [], tasks: []}});
  });
  return {queries, details, actions, disablePlanner:()=>{
    shell['/api/unified-search/status']={...status,file_search:{spotlight:true,dsh:false,index:true}};
  }};
}

it('routes a local file goal and an explicit topic from the Butler composer while leaving ordinary chat untouched',async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  try{
    const {queries}=await mockHost(page),chatMessages:string[]=[];
    await page.route('**/api/chat',route=>{
      chatMessages.push(route.request().postDataJSON().text);
      return route.fulfill({status:503,json:{error:'普通对话测试已收到消息'}});
    });
    await page.goto(origin+'/?app=butler');
    const input=page.getByRole('textbox',{name:'发送给 云舱的消息',exact:true});
    await input.fill('帮我找本机潮汐共振的论文');
    await input.press('Enter');
    await expect.poll(()=>queries.length).toBe(1);
    expect(String(queries[0].query)).toContain('潮汐共振');
    expect(chatMessages).toEqual([]);
    await input.fill('删除第一份');
    await input.press('Enter');
    await page.getByText('请在文件候选中选择具体文件，然后核对正文短语或预览收录位置。').waitFor();
    expect(chatMessages).toEqual([]);
    await input.fill('请解释热岛效应');
    await input.press('Enter');
    await expect.poll(()=>chatMessages).toEqual(['请解释热岛效应']);
    expect(queries).toHaveLength(1);
    await page.getByRole('button',{name:'查本机文件',exact:true}).click();
    await input.fill('alpha prime修正的弦宇宙学、');
    await input.press('Enter');
    await expect.poll(()=>queries.length).toBe(2);
    expect(String(queries[1].query)).toContain('alpha prime修正的弦宇宙学');
    expect(chatMessages).toHaveLength(1);

    await page.route('**/api/upload-transfers',route=>{
      const {id,size}=route.request().postDataJSON();
      return route.fulfill({json:{id,status:'complete',receivedBytes:size,nextIndex:1,
        attachment:{id,name:'fixture.txt',mimeType:'text/plain',size,url:'/api/attachments/'+id}}});
    });
    await page.locator('.chat-pane input[type=file]').setInputFiles({name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('test')});
    await page.getByRole('button',{name:'移除 fixture.txt'}).waitFor({timeout:6000});
    expect(await page.getByRole('button',{name:'查本机文件',exact:true}).isDisabled()).toBe(true);
    await input.fill('帮我找本机潮汐共振的论文');
    await input.press('Enter');
    await expect.poll(()=>chatMessages.length).toBe(2);
    expect(queries).toHaveLength(2);
  }finally{await page.close();}
},30000);

it('retries failed Butler uploads without skipping later files or submitting a partial message',async()=>{
  const page=await browser.newPage({viewport:{width:390,height:820}});
  page.setDefaultTimeout(7500);
  try{
    await mockHost(page);
    const saved:string[]=[],names:string[]=[],sent:string[][]=[];
    await page.route('**/api/chat',route=>{
      sent.push(route.request().postDataJSON().attachmentIds);
      return route.fulfill({status:503,json:{error:'Message received by test'}});
    });
    await page.route('**/api/upload-transfers',route=>{
      const {id,name,mime,size}=route.request().postDataJSON();
      names.push(name);
      if(names.length===1)return route.fulfill({status:422,json:{error:'Upload failed'}});
      saved.push(id);
      return route.fulfill({json:{id,status:'complete',receivedBytes:size,nextIndex:1,
        attachment:{id,name,mimeType:mime,size,url:'/api/attachments/'+id}}});
    });
    await page.goto(origin+'/?app=butler');
    const input=page.getByRole('textbox',{name:'发送给 云舱的消息',exact:true});
    await input.fill('一起发送');
    await page.locator('.chat-pane input[type=file]').setInputFiles(['first.txt','next.txt'].map(name=>({name,mimeType:'text/plain',buffer:Buffer.from(name)})));
    const retry=page.getByRole('button',{name:'重试上传 first.txt',exact:true});
    await retry.waitFor();
    await page.getByRole('button',{name:'移除 next.txt',exact:true}).waitFor();
    const send=page.getByRole('button',{name:'发送消息',exact:true});
    expect(await send.isDisabled()).toBe(true);
    await input.press('Enter');
    await retry.click();
    await expect.poll(()=>send.isEnabled()).toBe(true);
    expect(names).toEqual(['first.txt','next.txt','first.txt']);
    expect(sent).toEqual([]);
    await send.click();
    await expect.poll(()=>sent).toEqual([[saved[1],saved[0]]]);
  }finally{await page.close();}
},30000);

it('keeps the local file conversation out of a remote Butler chat',async()=>{
  const page=await browser.newPage();
  try{
    const {queries}=await mockHost(page);
    const requests:string[]=[];
    page.on('request',request=>{if(request.url().includes('/api/unified-search/'))requests.push(request.url());});
    await page.route('**/api/mobile/access',route=>route.fulfill({json:{mode:'public',paired:true,enabled:true}}));
    await page.goto(origin+'/?app=butler');
    await page.getByRole('textbox',{name:'发送给 云舱的消息',exact:true}).waitFor();
    expect(await page.getByRole('button',{name:'查本机文件',exact:true}).count()).toBe(0);
    await page.getByRole('button',{name:'统一搜索',exact:true}).click();
    await page.getByText('请在运行管家的主机上使用，搜索已选文件夹、管家对话和任务。').waitFor();
    expect(requests).toEqual([]);
    expect(queries).toEqual([]);
  }finally{await page.close();}
},30000);

it('blocks local search when a computer-scoped URL still has the previous local handshake',async()=>{
  const page=await browser.newPage();
  try{
    await mockHost(page);
    const searches:string[]=[];
    page.on('request',request=>{if(request.url().includes('/api/unified-search/'))searches.push(request.url());});
    await page.goto(origin+'/?app=butler');
    const input=page.getByRole('textbox',{name:'发送给 云舱的消息',exact:true});
    await page.getByRole('button',{name:'查本机文件',exact:true}).waitFor();
    await page.evaluate(()=>history.replaceState(history.state,'','/computers/11111111-1111-4111-8111-111111111111/?app=butler'));
    await input.fill('查找本机文件');
    expect(await page.getByRole('button',{name:'查本机文件',exact:true}).count()).toBe(0);
    await page.getByRole('button',{name:'统一搜索',exact:true}).click();
    await page.getByText('请在运行管家的主机上使用，搜索已选文件夹、管家对话和任务。').waitFor();
    const rejected=await page.evaluate(`(async()=>{
      const {streamFileSearch}=await import('/src/client/file-search-stream.ts');
      try{await streamFileSearch({query:'fixture'},new AbortController().signal,()=>{});return false;}
      catch(error){return error instanceof Error&&error.message==='文件查找需要本机连接。';}
    })()`);
    expect(rejected).toBe(true);
    expect(searches).toEqual([]);
  }finally{await page.close();}
},30000);

it('opens from Files, refines Chinese and literal clues, previews a specific result, and searches independently from the toolbar', async () => {
  const page = await browser.newPage({viewport: {width: 1320, height: 900}});
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(8000);
  try {
    const {queries, details, actions, disablePlanner} = await mockHost(page);
    await page.goto(origin + '/tests/fixtures/workflow-console.html?view=app&home=1', {waitUntil: 'domcontentloaded'});
    await page.getByRole('button', {name: '稍后设置', exact: true}).click();
    await page.getByRole('button', {name: '文件中心', exact: true}).click();
    const center = page.getByRole('main', {name: '主机文件中心'});
    await center.getByRole('searchbox', {name: '搜索文件中心'}).fill(description);
    await center.getByRole('button', {name: '按描述查找本机文件'}).click();
    const finder = center.getByRole('region', {name: '本机文件查找'});
    const input = finder.getByRole('textbox', {name: '描述要找的内容'});
    expect(await input.inputValue()).toBe(description);
    await finder.getByRole('checkbox', {name: /DSH/}).waitFor();
    expect(await finder.getByRole('checkbox', {name:/自动评估/}).count()).toBe(0);
    await input.press('Enter');
    await finder.getByRole('button', {name: alternative.name, exact: true}).waitFor();
    expect(await finder.getByRole('article').count()).toBe(2);
    expect(await finder.getByText(/urban heat island/).isVisible()).toBe(true);
    expect(await finder.getByText('系统文件索引 部分完成 · 独立索引已完成').isVisible()).toBe(true);
    expect(queries).toEqual([{query: description, source: 'file', task_status: '', use_dsh: true, use_spotlight: true}]);

    await finder.getByRole('button', {name: '补充线索'}).click();
    expect(await input.inputValue()).toBe('');
    await finder.getByText('已有线索：' + description, {exact: true}).waitFor();
    await input.fill(author);
    await finder.getByRole('button', {name: '查找', exact: true}).click();
    const candidate = finder.getByRole('article').filter({hasText: study.name});
    await candidate.getByRole('button', {name: '查看原文'}).click();
    const preview = finder.getByRole('dialog');
    await preview.getByText(passage, {exact: true}).waitFor();
    expect(await preview.getByRole('heading', {name: study.name}).isVisible()).toBe(true);
    expect(details).toEqual(['/api/unified-search/files/' + study.id]);
    await preview.getByRole('button', {name: '关闭原文'}).click();
    expect(await finder.getByRole('article').count()).toBe(1);
    expect(queries[1]).toEqual({query: author, previous_query: description, source: 'file', task_status: '', use_dsh: true, use_spotlight: true});
    await candidate.getByRole('button', {name: '在文件管理器中定位'}).click();
    await finder.getByText('已请求在文件管理器中定位。', {exact: true}).waitFor();
    expect(actions).toEqual(['/api/unified-search/files/' + study.id + '/reveal']);

    const rail = page.locator('.application-rail');
    await rail.getByRole('button', {name: '找功能', exact: true}).click();
    const toolbar = page.getByRole('dialog', {name: '找功能', exact: true});
    const newQuery = 'Ｃ＃ and .NET [draft] 57%';
    await toolbar.getByRole('searchbox', {name: '找功能'}).fill(newQuery);
    await toolbar.getByRole('button', {name: '按描述查找本机文件'}).click();
    const independent = toolbar.getByRole('region', {name: '本机文件查找'});
    expect(await independent.getByRole('textbox').inputValue()).toBe(newQuery);
    await independent.getByRole('checkbox', {name: /DSH/}).uncheck();
    await independent.getByRole('checkbox', {name: /系统文件索引/}).uncheck();
    await independent.getByRole('button', {name: '查找', exact: true}).click();
    await independent.getByRole('button', {name: study.name, exact: true}).waitFor();
    expect(queries[2]).toEqual({query: newQuery, source: 'file', task_status: '', use_dsh: false, use_spotlight: false});
    disablePlanner();
    await toolbar.getByRole('button', {name:'收起文件查找'}).click();
    await toolbar.getByRole('button', {name:'按描述查找本机文件'}).click();
    await independent.getByRole('checkbox', {name:/系统文件索引/}).waitFor();
    expect(await independent.getByRole('checkbox', {name:/DSH/}).count()).toBe(0);
    await independent.getByRole('button', {name:'查找',exact:true}).click();
    await independent.getByRole('button', {name:study.name,exact:true}).waitFor();
    expect(queries[3]).toMatchObject({use_dsh:false,use_spotlight:true});
    expect(errors).toEqual([]);
  } finally {await page.close();}
}, 60_000);

it('reviews synthetic rounds on a capable host, preserves first-round candidates and honors per-query controls', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  try {
    const [first,...later]=feedback.rounds;
    const {queries} = await mockHost(page,{...feedback,rounds:[{...first,leader_checks:[
      {term:'β′ corrections',rank:1,status:'unconfirmed',duration_ms:320,checkedFrom:1,checkedThrough:3}]},...later]});
    await page.goto(origin + '/tests/fixtures/workflow-console.html?view=app&home=1', {waitUntil:'domcontentloaded'});
    await page.getByRole('button', {name:'稍后设置',exact:true}).click();
    await page.getByRole('button', {name:'文件中心',exact:true}).click();
    await page.getByRole('button', {name:'按描述查找本机文件'}).click();
    const finder=page.getByRole('region',{name:'本机文件查找'});
    const option=finder.getByRole('checkbox',{name:/自动评估并再搜.*发送查询、检索词和匿名命中情况/});
    const report=finder.getByRole('region',{name:'自动评估记录'});
    const submit=finder.getByRole('button',{name:'查找',exact:true});
    expect(await option.isChecked()).toBe(true);
    await finder.getByRole('textbox').fill(description);
    await submit.click();
    await report.getByRole('heading',{name:'自动评估 · 已有足够的匹配'}).waitFor();
    expect(await report.getByText(/最终结果采用第/).count()).toBe(0);
    expect(queries[0]).toMatchObject({use_dsh:true,use_feedback:true});
    await report.getByText('第 1 轮 · 1 个候选 · 匹配较弱',{exact:true}).click();
    expect(await report.getByText('检索词　heat island',{exact:true}).isVisible()).toBe(true);
    expect(await report.getByText('首位 PDF 正文核验 · β′ corrections · 第 1–3 页 · 尚未核实',{exact:true}).isVisible()).toBe(true);
    expect(await report.getByText('第一轮合成候选.pdf',{exact:true}).isVisible()).toBe(true);
    expect(await report.getByText('云舱文件索引 部分完成 · 独立索引已完成',{exact:true}).isVisible()).toBe(true);
    await report.getByText('第 2 轮 · 2 个候选 · 有明确匹配',{exact:true}).click();
    expect(await report.getByText('检索词　urban temperature',{exact:true}).isVisible()).toBe(true);
    expect(await report.getByText(/上轮靠前的 1 项中，本轮仍有 0 项在前列。题名证据增强。来源覆盖改善。/).isVisible()).toBe(true);
    expect(await report.getByText('DSH 复核了前 2 项的匿名证据，其中 1 项有完整题名命中。',{exact:true}).isVisible()).toBe(true);
    expect(await report.getByRole('list').nth(1).getByRole('listitem').allTextContents()).toEqual([alternative.name,study.name]);
    const article=finder.getByRole('article').filter({hasText:study.name});
    await article.getByRole('button',{name:'查看原文'}).click();
    await finder.getByRole('dialog').getByText(passage,{exact:true}).waitFor();
    await finder.getByRole('button',{name:'关闭原文'}).click();

    await option.uncheck();
    await submit.click();
    await article.waitFor();
    expect(queries[1]).toMatchObject({use_feedback:false,use_dsh:true});
    expect(await report.count()).toBe(0);
    const dsh=finder.getByRole('checkbox',{name:/DSH/});
    await dsh.uncheck();
    expect(await option.count()).toBe(0);
    await submit.click();
    await article.waitFor();
    expect(queries[2]).toMatchObject({use_dsh:false});
    expect(queries[2]).not.toHaveProperty('use_feedback');
    await dsh.check();
    expect(await option.isChecked()).toBe(false);
  } finally {await page.close();}
},30_000);

it('identifies the round used for final ranking and keeps a weaker round available for inspection', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  const referenceFile = '末轮合成参考.pdf';
  try {
    await mockHost(page, {
      stop:'no_gain', retained_round:2,
      rounds:[
        {...feedback.rounds[0],retained:true},
        {...feedback.rounds[1],decision:'ambiguous',retained:true},
        {round:3,terms:['night temperature'],candidates:3,coverage:{spotlight:'complete',index:'complete'},
          names:[referenceFile,study.name,alternative.name],retained:false},
      ],
    });
    await page.goto(origin + '/tests/fixtures/workflow-console.html?view=app&home=1', {waitUntil:'domcontentloaded'});
    await page.getByRole('button', {name:'稍后设置',exact:true}).click();
    await page.getByRole('button', {name:'文件中心',exact:true}).click();
    await page.getByRole('button', {name:'按描述查找本机文件'}).click();
    const finder = page.getByRole('region',{name:'本机文件查找'});
    await finder.getByRole('textbox').fill(description);
    await finder.getByRole('button',{name:'查找',exact:true}).click();
    const report = finder.getByRole('region',{name:'自动评估记录'});
    await report.getByText('最终结果采用第 2 轮排序',{exact:true}).waitFor();
    const reference = report.getByText('第 3 轮 · 3 个候选 · 未发现更强匹配，本轮仅供参考',{exact:true});
    expect(await reference.isVisible()).toBe(true);
    expect(await report.getByText(referenceFile,{exact:true}).isVisible()).toBe(false);
    await reference.click();
    expect(await report.getByRole('listitem').allTextContents()).toEqual([referenceFile,study.name,alternative.name]);
    expect(await finder.getByRole('article').getByRole('heading').allTextContents()).toEqual([alternative.name,study.name]);
  } finally {await page.close();}
},30_000);

const comparison={previousRound:1,previousTop:[{title:[0],snippet:[],index:[],reference:false}]};

it('opens a local candidate before ranking, adds body evidence, and distinguishes a truncated stream from completion',async()=>{
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  let response:ServerResponse|undefined;
  const heldResponse=()=>new Promise<ServerResponse>(resolve=>{onStream=res=>{response=res;resolve(res);};});
  const frame=(event:FileSearchStreamEvent)=>JSON.stringify(event)+'\n';
  const topic='urban heat island';
  const improved={...alternative,reasons:['PDF 第 1 页正文短语：'+topic]};
  try{
    const {actions}=await mockHost(page,feedback);
    const requests:Record<string,string>[]=[];
    await page.route('**/api/unified-search/query',route=>{
      requests.push(route.request().headers());
      return route.continue();
    });
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'稍后设置',exact:true}).click();
    await page.getByRole('button',{name:'文件中心',exact:true}).click();
    await page.getByRole('button',{name:'按描述查找本机文件'}).click();
    const finder=page.getByRole('region',{name:'本机文件查找'});
    await finder.getByRole('textbox').fill(description);
    const submit=finder.getByRole('button',{name:'查找',exact:true});
    const pending=heldResponse();
    await submit.click();
    const stream=await pending;
    const early=frame({type:'progress',snapshot:{stage:'local',round:1,results:[study],terms:[description]}});
    // Split a Chinese character across HTTP writes.
    const bytes=Buffer.from(early), cut=bytes.indexOf(Buffer.from('热'))+1;
    stream.write(bytes.subarray(0,cut));
    stream.write(bytes.subarray(cut));
    const local=finder.locator('[data-search-stage="local"]');
    await local.getByRole('button',{name:'打开',exact:true}).click();
    expect(actions).toEqual([`/api/unified-search/files/${study.id}/open`]);
    expect(requests[0]).toMatchObject({accept:'application/x-ndjson','x-butler-token':'synthetic-token'});
    expect(await finder.getByRole('button',{name:'停止查找'}).isVisible()).toBe(true);

    stream.write(frame({type:'progress',snapshot:{stage:'searching',round:1,terms:[topic],results:[improved]}}));
    const checking=finder.locator('[data-search-stage="searching"][data-search-round="1"]');
    await checking.getByText(improved.reasons[0],{exact:false}).waitFor();
    expect(await checking.getByRole('heading').allTextContents()).toEqual([improved.name]);
    stream.write(frame({type:'progress',snapshot:{stage:'round',round:1,terms:[topic],results:[improved,study]}}));
    await finder.locator('[data-search-stage="round"]').getByRole('button',{name:study.name,exact:true}).waitFor();
    const result:SearchResponse={results:[study,improved],duration_ms:42,used_deepseek:true,warnings:[],message:'检索完成',
      file_search:{planner:'dsh',spotlight:true,variants:[topic],feedback}};
    stream.end(frame({type:'complete',result}));
    const final=finder.locator('[data-search-stage="complete"]');
    await final.waitFor();
    expect(await final.getByRole('heading').allTextContents()).toEqual(result.results.map(hit=>hit.name));
    expect(requests).toHaveLength(1);
    expect(await finder.getByRole('region',{name:'自动评估记录'}).isVisible()).toBe(true);

    const interrupted=heldResponse();
    await submit.click();
    const next=await interrupted;
    next.end(early);
    await finder.getByRole('alert').getByText(/最终排序返回前中断/).waitFor();
    expect(await finder.getByText('搜索中断 · 1 个候选').isVisible()).toBe(true);
    expect(await final.count()).toBe(0);
    expect(await finder.getByRole('heading',{name:study.name}).isVisible()).toBe(true);
    expect(requests).toHaveLength(2);

    const cancelled=heldResponse();
    await submit.click();
    const last=await cancelled;
    const closed=new Promise<void>(resolve=>last.once('close',resolve));
    last.write(early);
    await local.getByRole('button',{name:study.name,exact:true}).waitFor();
    await finder.getByRole('button',{name:'停止查找'}).click();
    await closed;
    expect(await finder.getByRole('article').count()).toBe(0);
    expect(await finder.getByRole('alert').count()).toBe(0);
    expect(requests).toHaveLength(3);
  }finally{response?.end();onStream=undefined;await page.close();}
},30_000);

const initialRound={...feedback.rounds[0],candidates:2,names:[alternative.name,study.name]};
const secondRound={...feedback.rounds[1],comparison,names:[study.name,alternative.name]};
const previousOrder={...secondRound,ranking:'previous' as const,retained:false};
const reviewCases:{
  label:string; report:FileSearchFeedback; results:SearchHit[]; finalRound:number|null; expectedSummaries:string[];
}[]=[
  {label:'selects the prior ranking and stops', results:[alternative,study], finalRound:1,
    report:{stop:'satisfied',retained_round:1,rounds:[initialRound,{...previousOrder,action:'stop'}]},
    expectedSummaries:['第 2 轮 · 2 个候选 · 有明确匹配 · DSH 选择第 1 轮排序 · DSH 决定停止查找']},
  {label:'selects the current ranking and asks to retry when there are no fresh terms', results:[study,alternative], finalRound:2,
    report:{stop:'no_new_terms',rounds:[initialRound,{...secondRound,decision:'ambiguous',ranking:'current',action:'retry'}]},
    expectedSummaries:['第 2 轮 · 2 个候选 · 结果有歧义 · DSH 选择本轮排序 · DSH 决定继续查找']},
  {label:'selects an earlier ranking before switching to the third round', results:[study,alternative], finalRound:3,
    report:{stop:'satisfied',rounds:[initialRound,{...previousOrder,decision:'ambiguous',action:'retry'},
      {...secondRound,round:3,action:'stop',ranking:'current'}]},
    expectedSummaries:['第 2 轮 · 2 个候选 · 结果有歧义 · DSH 选择第 1 轮排序 · DSH 决定继续查找',
      '第 3 轮 · 2 个候选 · 有明确匹配 · DSH 选择本轮排序 · DSH 决定停止查找']},
  {label:'times out before comparing the two rankings', results:[study,alternative], finalRound:null,
    report:{stop:'budget',rounds:[initialRound,{...secondRound,decision:undefined}]},
    expectedSummaries:['第 2 轮 · 2 个候选']},
  ...(['budget','review_unavailable'] as const).map(stop=>({
    label:'falls back to the prior ranking after '+stop, results:[alternative,study], finalRound:1,
    report:{stop,retained_round:1,rounds:[initialRound,{...secondRound,decision:undefined,retained:false}]},
    expectedSummaries:['第 2 轮 · 2 个候选 · 本机沿用已有排序，本轮仅供参考'],
  })),
];

it.each(reviewCases)('shows the two independent DSH decisions when the review $label', async scenario => {
  const page=await browser.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await mockHost(page,scenario.report,scenario.results);
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'稍后设置',exact:true}).click();
    await page.getByRole('button',{name:'文件中心',exact:true}).click();
    await page.getByRole('button',{name:'按描述查找本机文件'}).click();
    const finder=page.getByRole('region',{name:'本机文件查找'});
    await finder.getByRole('textbox').fill(description);
    await finder.getByRole('button',{name:'查找',exact:true}).click();
    const report=finder.getByRole('region',{name:'自动评估记录'});
    await report.waitFor();
    const summaries=report.locator('summary');
    for(const [i,expected] of scenario.expectedSummaries.entries()){
      expect((await summaries.nth(i+1).innerText()).trim()).toBe(expected);
    }
    const final=report.getByText(/最终结果采用第/);
    if(scenario.finalRound===null) expect(await final.count()).toBe(0);
    else expect(await final.textContent()).toBe(`最终结果采用第 ${scenario.finalRound} 轮排序`);
    expect(await report.getByText(/未发现更强匹配/).count()).toBe(0);
    await summaries.nth(1).click();
    expect(await report.getByText('对照第 1 轮前 1 项的匿名证据。',{exact:true}).first().isVisible()).toBe(true);
    if(scenario.report.stop==='budget' || scenario.report.stop==='review_unavailable'){
      expect(await report.getByText(/DSH (?:复核|选择|决定)/).count()).toBe(0);
      expect(await report.getByText(/题名证据增强。/).isVisible()).toBe(true);
    }
    expect(await finder.getByRole('article').getByRole('heading').allTextContents()).toEqual(scenario.results.map(hit=>hit.name));
  } finally {await page.close();}
},30_000);

it.each(['重新查找', '停止查找', '关闭自动评估', '收起文件查找'])('discards an in-flight synthetic response after %s and accepts a fresh query', async action => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  const delayed = '合成延迟线索', fresh = '新的合成线索';
  const staleHit = {...study, id: 'discarded-fixture', name: '已放弃的合成候选.pdf'};
  try {
    const {queries} = await mockHost(page,feedback);
    let capture!: (route: Route) => void;
    const pending = new Promise<Route>(resolve => { capture = resolve; });
    await page.route('**/api/unified-search/query', route => {
      if (route.request().postDataJSON().query === delayed) capture(route);
      else return route.fallback();
    });
    await page.goto(origin + '/tests/fixtures/workflow-console.html?view=app&home=1', {waitUntil: 'domcontentloaded'});
    await page.getByRole('button', {name: '稍后设置', exact: true}).click();
    await page.getByRole('button', {name: '文件中心', exact: true}).click();
    await page.getByRole('button', {name: '按描述查找本机文件'}).click();
    const finder = page.getByRole('region', {name: '本机文件查找'});
    const input = finder.getByRole('textbox', {name: '描述要找的内容'});
    const submit = finder.getByRole('button', {name: '查找', exact: true});
    if (action === '重新查找') {
      await input.fill(description);
      await submit.click();
      await finder.getByRole('button', {name: '补充线索', exact: true}).click();
    }
    await input.fill(delayed);
    await submit.click();
    const held = await pending;
    expect(held.request().postDataJSON()).toMatchObject({use_feedback:true});
    const cancelled = page.waitForEvent('requestfailed', request => request === held.request());
    if(action==='关闭自动评估') await finder.getByRole('checkbox',{name:/自动评估/}).uncheck();
    else if(action==='收起文件查找') await page.getByRole('button',{name:action,exact:true}).click();
    else await finder.getByRole('button', {name: action, exact: true}).click();
    // Complete the held route after cancellation, before submitting anything that
    // could mask the stale response by replacing its request id.
    await held.fulfill({json: {results: [staleHit], message: '已放弃的结果', warnings: [], duration_ms: 100, used_deepseek: true,
      file_search:{planner:'dsh',spotlight:true,variants:[],feedback}} satisfies SearchResponse});
    await cancelled;
    if(action==='收起文件查找') await page.getByRole('button',{name:'按描述查找本机文件',exact:true}).click();
    expect(await finder.getByRole('button', {name: staleHit.name}).count()).toBe(0);
    expect(await finder.getByRole('alert').count()).toBe(0);
    expect(await finder.getByRole('region',{name:'自动评估记录'}).count()).toBe(0);

    await input.fill(fresh);
    await submit.click();
    await finder.getByRole('button', {name: alternative.name, exact: true}).waitFor();
    expect(queries.at(-1)).toMatchObject({query: fresh, source: 'file',use_feedback:action!=='关闭自动评估'});
    expect(queries.at(-1)).not.toHaveProperty('previous_query');
    expect(await finder.getByRole('button', {name: staleHit.name}).count()).toBe(0);
  } finally { await page.close(); }
}, 30_000);

it('binds a chat follow-up to the chosen file after a rank swap and previews collection only after body verification',async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(10000);
  const folder={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',kind:'folder',name:'研究资料',parentId:null};
  const phrase='private marker';
  const verifiedPhrase='verified local phrase';
  const requests:Record<string,unknown>[]=[],checks:{id:string;body:unknown}[]=[],writes:string[]=[];
  let stream:ServerResponse|undefined;
  const pending=new Promise<ServerResponse>(resolve=>{onStream=res=>{stream=res;resolve(res);};});
  try {
    await mockHost(page);
    page.on('request',req=>{
      const path=new URL(req.url()).pathname;
      if(req.method()!=='GET'&&(/^\/api\/files(?:\/|$)/.test(path)||path==='/api/chat'))writes.push(path);
    });
    await page.route('**/api/unified-search/query',route=>{requests.push(route.request().postDataJSON());return route.continue();});
    await page.route('**/api/unified-search/files/*/verify',route=>{
      checks.push({id:new URL(route.request().url()).pathname.split('/').at(-2)!,body:route.request().postDataJSON()});
      return route.fulfill({json:route.request().postDataJSON().phrase===verifiedPhrase
        ? {status:'matched',evidence:'在 PDF 第 2 页找到该短语。',page:2}
        : {status:'unconfirmed',evidence:'未在已检查的页面发现该短语。'}});
    });
    await page.route('**/api/host/files?*',route=>route.fulfill({json:{items:[{name:study.name,path:study.path,directory:false,size:138,modifiedAt:new Date(study.mtime*1000).toISOString()}],nextOffset:null}}));
    await page.route('**/api/files?*',route=>{
      const root=!new URL(route.request().url()).searchParams.has('parentId');
      return route.fulfill({json:{items:root?[folder]:[],breadcrumbs:root?[]:[folder],nextOffset:null}});
    });
    await page.goto(origin+'/?app=butler');
    const input=page.getByRole('textbox',{name:'发送给 云舱的消息',exact:true});
    const search='帮我找本机潮汐共振的论文';
    await input.fill(search+'，核对正文有没有提到 '+phrase+'，确认后收进'+folder.name);
    await input.press('Enter');
    const chat=page.getByRole('region',{name:'会话文件查找'});
    const response=await pending;
    const write=(event:FileSearchStreamEvent)=>response.write(JSON.stringify(event)+'\n');
    write({type:'progress',snapshot:{stage:'local',round:1,terms:[],results:[alternative,study]}});
    const buttons=chat.locator('.file-chat-candidates .file-chat-name');
    await expect.poll(()=>buttons.allTextContents()).toEqual([alternative.name,study.name]);
    write({type:'progress',snapshot:{stage:'round',round:1,terms:['潮汐共振'],results:[study,alternative]}});
    await expect.poll(()=>buttons.allTextContents()).toEqual([study.name,alternative.name]);
    await input.fill('核对第二篇正文有没有提到 '+phrase+'，确认后收进'+folder.name);
    await input.press('Enter');
    await chat.getByText(/请按文件名选择/).waitFor();
    expect(checks).toHaveLength(0);
    await chat.getByRole('button',{name:study.name,exact:true}).click();
    const selection=chat.getByRole('region',{name:'所选文件'});
    await selection.getByText(/正文尚未证实/).waitFor();
    expect(await selection.getByRole('region',{name:'收录预览'}).count()).toBe(0);
    await selection.getByRole('textbox',{name:'核验正文中的短语'}).fill(verifiedPhrase);
    await selection.getByRole('button',{name:'核验正文',exact:true}).click();
    await selection.getByText(/正文已核实/).waitFor();
    const preview=selection.getByRole('region',{name:'收录预览'});
    await preview.getByText('拟新增副本　主机文件库 / '+folder.name+' / '+study.name,{exact:true}).waitFor();
    write({type:'complete',result:{results:[study,alternative],message:'查找结束',warnings:[],duration_ms:10,used_deepseek:true}});
    response.end();
    await chat.getByText('查找结束',{exact:true}).waitFor();
    expect(checks).toEqual([phrase,verifiedPhrase].map(term=>({id:study.id,body:{phrase:term,mtime:study.mtime}})));
    expect(requests).toHaveLength(1);expect(requests[0].query).toBe(search);
    expect(JSON.stringify(requests[0])).not.toContain(phrase);
    expect(JSON.stringify(requests[0])).not.toContain(folder.name);
    expect(writes).toEqual([]);
  } finally {stream?.end();onStream=undefined;await page.close();}
},40_000);
