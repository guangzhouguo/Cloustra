import {beforeAll,afterAll,expect,it} from 'vitest';
import express from 'express';
import type {Server} from 'node:http';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {mkdtempSync,mkdirSync,rmSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {AcceptanceService} from '../src/server/acceptance/service';
import {acceptanceRoutes} from '../src/server/acceptance/routes';
import {acceptanceBackend} from '../src/server/acceptance/backend';
import type {AutomaticReport} from '../src/server/acceptance/automatic';
import type {TaskCenterServices} from '../src/server/orchestration/task-center';
import type {AcceptanceSource} from '../src/shared/acceptance';

let vite:ViteDevServer,http:Server,browser:Browser,base:string,directory:string,service:AcceptanceService;
const target={kind:'super' as const,id:'a'.repeat(32)};
const existingTarget={kind:'super' as const,id:'b'.repeat(32)};
const savedBackend=acceptanceBackend({superagent:{detail:()=>({title:'历史任务',state:'accepted',canAccept:false,canContinue:false,result:'此前保存的交付结果：已修复下载文件名。',executions:[{key:'saved-run',digest:'saved-artifact'}],events:[{type:'accepted',text:'已核对原始交付文件。'}],collaboration:{artifactDigest:'saved-artifact',checks:[{label:'文件名正确',status:'passed',source:'reviewer',evidence:'独立核查确认文件名与约定一致。',digest:'saved-artifact'}]}})}} as unknown as TaskCenterServices);
const automaticTarget={kind:'super' as const,id:'c'.repeat(32)};
let autoVersion='automatic-1',autoRepairs=0,autoFinished=0;
const compactSources=new Map<string,AcceptanceSource>(),compactFinishes=new Map<string,number>(),finishClosesReview=new Set<string>();
const backend={finish:async(t:typeof target)=>{if(compactSources.has(t.id)){compactFinishes.set(t.id,(compactFinishes.get(t.id)??0)+1);if(finishClosesReview.has(t.id))compactSources.get(t.id)!.canReview=false;}else autoFinished++;},repair:async()=>{autoRepairs++;},source:(t:typeof target)=>compactSources.get(t.id)??(t.id===existingTarget.id?savedBackend.source(t):t.id===automaticTarget.id?{title:'自动验收任务',version:autoVersion,canReview:true,canRepair:true}:({title:'验收产品交付',version:'verified-build-1',canReview:true,canRepair:false}))};

function compactTask(options:{count?:number;automatic?:boolean;status?:'pass'|'fail'|'blocked';missing?:boolean}={}){
 const t={kind:'super' as const,id:randomUUID().replaceAll('-','')},count=options.count??3;
 compactSources.set(t.id,{title:'紧凑验收任务',version:'compact-build-1',canReview:true,canRepair:false});
 const checks=Array.from({length:count},(_,index)=>({id:'check-'+(index+1),title:'检查 '+(index+1),method:'读取实际测试输出',expected:'测试结果符合预期',requiredEvidence:['text' as const]}));
 const round:AutomaticReport['round']={sourceVersion:'compact-build-1',provenance:{entry:'fixture actual runner',environment:'browser test',capturedAt:new Date().toISOString()},cases:checks.map((check,index)=>({id:check.id,status:index===0?options.status??'pass':'pass',observation:'实际检查输出 '+(index+1),surface:'cli',evidence:options.missing&&index===0?[]:[{name:'test-'+(index+1)+'.txt',mime:'text/plain',description:'检查输出 '+(index+1),inspected:true,base64:Buffer.from('actual output: passed '+(index+1)).toString('base64')}]}))};
 if(options.automatic===false){const planned=service.plan(t,{requestId:randomUUID(),expectedRevision:0,checks});service.round(t,{requestId:randomUUID(),expectedRevision:planned.revision,...round});}
 else service.publishAutomatic(t,{checks,round});
 return t;
}
beforeAll(async()=>{
 directory=mkdtempSync(join(tmpdir(),'acceptance-browser-'));service=new AcceptanceService(directory,backend);
 const app=express();app.use((req,res,next)=>{res.locals.accessMode='local';if(req.method==='POST'&&req.header('X-Butler-Token')!=='acceptance-fixture')return res.sendStatus(403);next();});app.use('/api/orchestration/acceptance',acceptanceRoutes(service));
 http=app.listen(0,'127.0.0.1');await new Promise<void>(r=>http.once('listening',r));
 vite=await createServer({server:{headers:{'Content-Security-Policy':"media-src 'self' blob:"},host:'127.0.0.1',port:0,proxy:{'/api':`http://127.0.0.1:${(http.address() as {port:number}).port}`}},logLevel:'silent'});await vite.listen();base='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await vite?.close();await new Promise<void>(r=>http?.close(()=>r()));rmSync(directory,{recursive:true,force:true});});

it('reviews real evidence, marks a screenshot, returns one check, and preserves rounds after reload',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(7000);
 try{
  await page.goto(base+'/tests/fixtures/acceptance.html');await page.getByText('逐项验收 · 用证据核对结果',{exact:true}).click();
  await page.getByLabel('验收检查项',{exact:true}).fill('手机上可以查看完整结果');await page.getByLabel('验收验证方法').fill('在手机宽度打开任务结果并查看证据');await page.getByLabel('验收预期结果').fill('内容可读，操作按钮不溢出');await page.getByRole('button',{name:'保存检查项',exact:true}).click();
  const card=page.getByRole('article',{name:'手机上可以查看完整结果'});await card.getByText('修改标准',{exact:true}).click();await card.getByLabel('修改预期结果',{exact:false}).fill('内容可读，按钮完整可见且没有横向溢出');await card.getByRole('button',{name:'保存修改',exact:true}).click();await expect.poll(()=>service.detail(target).checks[0].expected).toContain('没有横向溢出');await card.getByText('记录验证结果',{exact:true}).click();
  await card.getByLabel('实测入口 手机').fill('/task/result');await card.getByLabel('观察结果 手机').fill('手机视图完整显示任务内容');await card.getByRole('button',{name:'保存本轮验证'}).click();
  await expect.poll(()=>service.detail(target).items[0]?.state).toBe('uncertain');expect(await card.getByRole('button',{name:'接受此项'}).isDisabled()).toBe(true);
  const screenshot=await page.screenshot();await card.getByLabel('观察结果 手机').fill('实际页面已核对，按钮和文字均可见');
  await card.getByLabel('证据文件 手机').setInputFiles({name:'phone.png',mimeType:'image/png',buffer:screenshot});await card.getByLabel('证据说明 phone.png').fill('390px 宽度下的实际验收页面');await card.getByText('我已查看这些证据',{exact:false}).click();await card.getByRole('button',{name:'保存本轮验证'}).click();
  await expect.poll(()=>service.detail(target).items[0]?.state).toBe('pass');await card.getByRole('button',{name:'查看证据'}).click();
  const picture=card.getByRole('img');await picture.waitFor();await picture.scrollIntoViewIfNeeded();await card.getByRole('button',{name:'标记问题区域'}).click();await picture.scrollIntoViewIfNeeded();
  const box=(await picture.boundingBox())!;await page.mouse.move(box.x+20,box.y+20);await page.mouse.down();await page.mouse.move(box.x+80,box.y+80);await page.mouse.up();
  await card.getByLabel('验收意见 手机').fill('标记处的间距需要调整');await card.getByRole('button',{name:'退回此项'}).click();
  await expect.poll(()=>service.detail(target).items[0]?.state).toBe('changes');expect(service.detail(target).reviews.at(-1)?.region?.width).toBeGreaterThan(0);
  await card.getByLabel('观察结果 手机').fill('已修复间距，重新核对同一任务结果');await card.getByLabel('证据文件 手机').setInputFiles({name:'recheck.png',mimeType:'image/png',buffer:await page.screenshot()});await card.getByLabel('证据说明 recheck.png').fill('复验时的实际页面');await card.getByText('我已查看这些证据',{exact:false}).click();await card.getByRole('button',{name:'保存本轮验证'}).click();
  await expect.poll(()=>service.detail(target).rounds.length).toBe(3);await card.getByLabel('验收意见 手机').fill('已核对复验截图，符合完成标准');await card.getByRole('button',{name:'接受此项'}).click();await page.getByText('本版本的检查项已全部接受',{exact:false}).waitFor();
  expect(new AcceptanceService(directory,backend).detail(target).complete).toBe(true);
  await page.reload();await page.locator('.acceptance-panel>summary').click();await page.getByText('本版本的检查项已全部接受',{exact:false}).waitFor();await page.getByText('复验历史 · 3 轮',{exact:true}).click();await page.getByText('退回：标记处的间距需要调整',{exact:false}).waitFor();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const out=resolve('.local/acceptance-verification');mkdirSync(out,{recursive:true});await page.screenshot({path:join(out,'phone-history.png'),fullPage:true});
  await page.setViewportSize({width:1280,height:900});await page.evaluate(()=>{window.scrollTo(0,0);});await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));expect(await page.locator('.acceptance-panel').count()).toBe(1);await page.screenshot({path:join(out,'desktop-history.png')});
 }finally{await page.close();}
},40000);

it('plays a recorded video under the real host media policy',async()=>{
 const page=await browser.newPage();page.setDefaultTimeout(7000);
 try{
  await page.goto(base+'/tests/fixtures/acceptance.html');
  const recording=await page.evaluate(async()=>{
   const canvas=document.createElement('canvas');canvas.width=160;canvas.height=90;
   const context=canvas.getContext('2d')!,stream=canvas.captureStream(10),recorder=new MediaRecorder(stream,{mimeType:'video/webm'}),parts:Blob[]=[];
   recorder.ondataavailable=e=>parts.push(e.data);const done=new Promise<string>(resolve=>{recorder.onstop=()=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.readAsDataURL(new Blob(parts,{type:'video/webm'}));};});
   recorder.start();context.fillStyle='#3c6';context.fillRect(0,0,160,90);await new Promise(r=>setTimeout(r,250));context.fillStyle='#69f';context.fillRect(0,0,160,90);await new Promise(r=>setTimeout(r,250));recorder.stop();const data=await done;stream.getTracks().forEach(t=>t.stop());return data;
  });
  await page.locator('.acceptance-panel>summary').click();await page.getByLabel('验收检查项',{exact:true}).waitFor({state:'attached'});const add=page.getByText('添加检查项',{exact:true});if(await add.count())await add.click();
  await page.getByLabel('验收检查项',{exact:true}).fill('录屏可以播放');await page.getByLabel('验收验证方法').fill('查看实际录屏证据');await page.getByLabel('验收预期结果').fill('视频能够加载并播放');await page.getByLabel('验收必需证据').selectOption('video');await page.getByRole('button',{name:'保存检查项',exact:true}).click();
  const card=page.getByRole('article',{name:'录屏可以播放'});await card.getByText('记录验证结果',{exact:true}).click();await card.getByLabel('实测入口 录屏').fill('/recorded-test');await card.getByLabel('观察结果 录屏').fill('已录制实际画布变化');await card.getByLabel('证据文件 录屏').setInputFiles({name:'recording.webm',mimeType:'video/webm',buffer:Buffer.from(recording,'base64')});await card.getByLabel('证据说明 recording.webm').fill('浏览器实际录制的画布变化');await card.getByText('我已查看这些证据',{exact:false}).click();await card.getByRole('button',{name:'保存本轮验证'}).click();await card.getByRole('button',{name:'查看证据'}).click();
  const video=card.locator('video');await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.readyState)).toBeGreaterThan(0);await video.evaluate((v:HTMLVideoElement)=>v.play());await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.currentTime)).toBeGreaterThan(0);
 }finally{await page.close();}
},30000);

it('reuses the original request after a server error with an unknown write outcome',async()=>{
 const page=await browser.newPage();page.setDefaultTimeout(7000);const before=service.detail(target),requests:string[]=[];
 try{
  await page.route('**/api/orchestration/acceptance/super/*/plan',async route=>{
   requests.push(route.request().postDataJSON().requestId);
   if(requests.length===1){const response=await route.fetch();expect(response.ok()).toBe(true);await route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'验收回执暂不可用'})});}
   else await route.continue();
  });
  await page.goto(base+'/tests/fixtures/acceptance.html');await page.locator('.acceptance-panel>summary').click();await page.getByLabel('验收检查项',{exact:true}).waitFor({state:'attached'});const add=page.getByText('添加检查项',{exact:true});if(await add.count())await add.click();
  await page.getByLabel('验收检查项',{exact:true}).fill('回执异常后不重复保存');await page.getByLabel('验收验证方法').fill('保存成功后模拟回执异常并重试');await page.getByLabel('验收预期结果').fill('同一检查项只保存一次');await page.getByRole('button',{name:'保存检查项',exact:true}).click();
  const retry=page.getByRole('button',{name:'核对并重试原操作',exact:true});await retry.waitFor();expect(service.detail(target).revision).toBe(before.revision+1);await retry.click();await expect.poll(()=>requests.length).toBe(2);await retry.waitFor({state:'hidden'});
  expect(requests[0]).toBe(requests[1]);expect(service.detail(target).revision).toBe(before.revision+1);expect(service.detail(target).checks.length).toBe(before.checks.length+1);
 }finally{await page.close();}
},30000);

it('opens and exports existing task results without making the user create a checklist',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(7000);const writes:string[]=[];
 page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/api/orchestration/'))writes.push(r.url());});
 try{
  await page.goto(base+'/tests/fixtures/acceptance.html?existing');await page.locator('.acceptance-panel>summary').click();
  const result=page.getByRole('region',{name:'已有任务验收结果'});
  await result.getByText('此前保存的交付结果：已修复下载文件名。',{exact:true}).waitFor();
  expect(await result.getByText('原任务已验收',{exact:true}).isVisible()).toBe(true);
  expect(await page.getByLabel('验收检查项',{exact:true}).isVisible()).toBe(false);
  await result.getByText('核查依据 · 1 项',{exact:true}).click();await result.getByText('独立核查确认文件名与约定一致。',{exact:true}).waitFor();
  await result.getByText('原验收意见',{exact:true}).click();await result.getByText('已核对原始交付文件。',{exact:true}).waitFor();
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出验收记录',exact:true}).click();
  const exported=JSON.parse(readFileSync((await (await download).path())!,'utf8'));expect(exported.source.existingResult.summary).toContain('此前保存的交付结果');expect(exported.checks).toEqual([]);expect(exported.complete).toBe(false);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const out=resolve('.local/acceptance-existing-verification');mkdirSync(out,{recursive:true});await page.screenshot({path:join(out,'phone-result.png'),fullPage:true});
  await page.reload();await page.locator('.acceptance-panel>summary').click();await result.getByText('原任务已验收',{exact:true}).waitFor();
  expect(service.detail(existingTarget)).toMatchObject({revision:0,checks:[],rounds:[],reviews:[]});expect(writes).toEqual([]);
 }finally{await page.close();}
},25000);


it('shows automatically collected evidence, sends a return directly, and completes on human confirmation',async()=>{
 const make=():AutomaticReport=>({checks:[{id:'auto-test',title:'实际检查通过',method:'读取宿主执行的检查回执',expected:'输出与预期一致',requiredEvidence:['text']}],round:{sourceVersion:autoVersion,provenance:{entry:'host test runner',environment:'local',capturedAt:new Date().toISOString()},cases:[{id:'auto-test',status:'pass',observation:'宿主检查结果与预期一致。',surface:'cli',evidence:[{name:'host-result.json',mime:'application/json',description:'实际检查输出',inspected:true,base64:Buffer.from(JSON.stringify({actual:2+2,expected:4,passed:2+2===4})).toString('base64')}]}]}});
 service.publishAutomatic(automaticTarget,make());const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(7000);
 try{
  await page.goto(base+'/tests/fixtures/acceptance.html?automatic');await page.locator('.acceptance-panel>summary').click();
  const card=page.getByRole('article',{name:'实际检查通过'});await card.getByText('待验收',{exact:true}).waitFor();await card.getByRole('button',{name:'查看证据'}).click();await card.getByText('"passed":true',{exact:false}).waitFor();
  expect(await card.getByRole('button',{name:'接受此项'}).isEnabled()).toBe(true);
  await card.getByText('验收意见（退回时必填）',{exact:true}).click();await card.getByLabel('验收意见 实际检查通过').fill('请补充一次复验');await card.getByRole('button',{name:'退回此项'}).click();await expect.poll(()=>autoRepairs).toBe(1);await page.getByText('已退回 Agent',{exact:false}).waitFor();
  autoVersion='automatic-2';service.publishAutomatic(automaticTarget,make());await page.getByRole('button',{name:'刷新验收'}).click();await card.getByText('待验收',{exact:true}).waitFor();
  await card.getByRole('button',{name:'接受此项'}).click();await expect.poll(()=>autoFinished).toBe(1);await page.getByText('任务验收已完成',{exact:false}).waitFor();
  expect(service.detail(automaticTarget).rounds).toHaveLength(2);expect(service.detail(automaticTarget).reviews.map(r=>r.decision)).toEqual(['request_changes','accept']);
  await page.reload();await page.locator('.acceptance-panel>summary').click();await page.getByText('任务验收已完成',{exact:false}).waitFor();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const out=resolve('.local/automatic-acceptance-verification');mkdirSync(out,{recursive:true});await page.screenshot({path:join(out,'automatic-phone.png'),fullPage:true});
 }finally{await page.close();}
},30000);

it('confirms the current passed checks in order using each returned revision and finishes exactly once',async()=>{
 const t=compactTask(),initial=service.detail(t),requests:{requestId:string;expectedRevision:number;checkId:string;roundId:string}[]=[];
 finishClosesReview.add(t.id);const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(7000);
 try{
  await page.route(`**/api/orchestration/acceptance/super/${t.id}/reviews`,async route=>{requests.push(route.request().postDataJSON());await route.continue();});
  await page.goto(base+'/tests/fixtures/acceptance.html?compact&target='+t.id);
  await page.getByText('3/3 项检查通过 · 0 项已人工确认',{exact:true}).waitFor();
  expect(await page.getByRole('button',{name:'查看证据',exact:true}).first().isVisible()).toBe(false);
  expect(await page.getByLabel('验收检查项',{exact:true}).isVisible()).toBe(false);
  const confirm=page.getByRole('button',{name:'确认验收通过',exact:true});
  await confirm.evaluate((button:HTMLButtonElement)=>{button.click();button.click();});
  await page.getByText('本版本的检查项已全部接受，任务验收已完成。',{exact:true}).waitFor();
  expect(requests.map(r=>r.checkId)).toEqual(initial.items.map(item=>item.check.id));
  expect(requests.map(r=>r.expectedRevision)).toEqual([initial.revision,initial.revision+1,initial.revision+2]);
  expect(requests.map(r=>r.roundId)).toEqual(initial.items.map(item=>item.roundId));
  expect(new Set(requests.map(r=>r.requestId)).size).toBe(3);
  expect(compactFinishes.get(t.id)).toBe(1);expect(service.detail(t).source.canReview).toBe(false);
  expect(await page.getByRole('alert').count()).toBe(0);expect(await confirm.count()).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const out=resolve('.local/acceptance-compact-verification');mkdirSync(out,{recursive:true});await page.screenshot({path:join(out,'compact-phone.png'),fullPage:true});
 }finally{await page.close();}
},30000);

it.each([502,408])('stops a partly saved batch on an unknown HTTP %i receipt, recovers only that request, and requires a new click for the rest',async status=>{
 const t=compactTask(),initial=service.detail(t),requests:{requestId:string;expectedRevision:number;checkId:string}[]=[];
 const page=await browser.newPage();page.setDefaultTimeout(7000);
 try{
  await page.route(`**/api/orchestration/acceptance/super/${t.id}/reviews`,async route=>{
   requests.push(route.request().postDataJSON());
   if(requests.length===2){const response=await route.fetch();expect(response.ok()).toBe(true);await route.fulfill({status,json:{error:'本轮回执暂不可用'}});}else await route.continue();
  });
  await page.goto(base+'/tests/fixtures/acceptance.html?compact&target='+t.id);
  const confirm=page.getByRole('button',{name:'确认验收通过',exact:true});await confirm.click();
  const retry=page.getByRole('button',{name:'核对并重试原操作',exact:true});await retry.waitFor();
  expect(await confirm.isDisabled()).toBe(true);expect(requests).toHaveLength(2);expect(service.detail(t).accepted).toBe(2);
  await page.getByText('本次已确认 1/3 项；已保存的决定会保留，剩余项需重新确认。',{exact:true}).waitFor();
  await retry.click();await retry.waitFor({state:'hidden'});await page.getByText('3/3 项检查通过 · 2 项已人工确认',{exact:true}).waitFor();
  expect(requests).toHaveLength(3);expect(requests[2]).toEqual(requests[1]);expect(service.detail(t).revision).toBe(initial.revision+2);expect(compactFinishes.get(t.id)).toBeUndefined();
  await confirm.click();await page.getByText('任务验收已完成',{exact:false}).waitFor();
  expect(requests.map(r=>r.checkId)).toEqual(['check-1','check-2','check-2','check-3']);expect(requests[3].expectedRevision).toBe(initial.revision+2);expect(compactFinishes.get(t.id)).toBe(1);
 }finally{await page.close();}
},30000);

it('keeps failed, missing, outdated and returned checks visible while whole-result confirmation is disabled',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(7000);let writes=0;
 page.on('request',request=>{if(request.method()==='POST')writes++;});
 try{
  for(const problem of ['fail','blocked','missing','stale','changes'] as const){
   const t=compactTask({status:problem==='fail'||problem==='blocked'?problem:'pass',missing:problem==='missing'});
   if(problem==='stale')compactSources.get(t.id)!.version='compact-build-2';
   if(problem==='changes'){const current=service.detail(t);service.review(t,{requestId:randomUUID(),expectedRevision:current.revision,checkId:current.items[0].check.id,roundId:current.items[0].roundId,decision:'request_changes',reason:'需要补齐实际结果'},'测试用户');}
   await page.goto(base+'/tests/fixtures/acceptance.html?compact&target='+t.id);
   const pending=page.getByRole('list',{name:'仍需处理的检查'});await pending.waitFor();
   expect(await page.getByRole('button',{name:'确认验收通过',exact:true}).isDisabled()).toBe(true);
   const label={fail:'未通过',blocked:'未完成',missing:'证据不足',stale:'版本已更新',changes:'待修改'}[problem];
   expect(await pending.getByText(label,{exact:true}).first().isVisible()).toBe(true);
   if(problem==='missing')expect(await pending.getByText('缺少已核对的日志 / 文本，不能接受。',{exact:true}).isVisible()).toBe(true);
   expect(await page.getByRole('button',{name:'查看证据',exact:true}).first().isVisible()).toBe(false);
  }
  expect(writes).toBe(0);
 }finally{await page.close();}
},30000);

it.each(['version','round'] as const)('does not continue a batch when its frozen %s changes after the first saved review',async drift=>{
 const t=compactTask(),page=await browser.newPage();page.setDefaultTimeout(7000);let writes=0;
 try{
  await page.route(`**/api/orchestration/acceptance/super/${t.id}/reviews`,async route=>{
   writes++;const response=await route.fetch();expect(response.ok()).toBe(true);
   if(writes===1){
    if(drift==='version')compactSources.get(t.id)!.version='compact-build-2';
    else{const current=service.detail(t);service.round(t,{requestId:randomUUID(),expectedRevision:current.revision,sourceVersion:current.source.version,provenance:{entry:'new check execution',environment:'browser test',capturedAt:new Date().toISOString()},cases:[{id:'check-2',status:'pass',observation:'新一轮检查通过',surface:'cli',evidence:[{name:'rerun.txt',mime:'text/plain',description:'新一轮实测',inspected:true,base64:Buffer.from('new passed result').toString('base64')}]}]});}
   }
   await route.fulfill({status:200,json:service.detail(t)});
  });
  await page.goto(base+'/tests/fixtures/acceptance.html?compact&target='+t.id);await page.getByRole('button',{name:'确认验收通过',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'检查结果或版本已变化'}).waitFor();expect(writes).toBe(1);expect(service.detail(t).reviews).toHaveLength(1);expect(compactFinishes.get(t.id)).toBeUndefined();
 }finally{await page.close();}
},25000);

it('keeps manual acceptance individual and never finishes the task when a manual check is accepted',async()=>{
 const t=compactTask({count:1,automatic:false}),page=await browser.newPage();page.setDefaultTimeout(7000);
 try{
  await page.goto(base+'/tests/fixtures/acceptance.html?compact&target='+t.id);await page.getByText('请在检查明细中逐项确认，再完成任务的最终验收。',{exact:true}).waitFor();
  expect(await page.getByRole('button',{name:'确认验收通过',exact:true}).count()).toBe(0);
  await page.getByText('检查明细与补充证据',{exact:true}).click();const card=page.getByRole('article',{name:'检查 1',exact:true});await card.locator('.acceptance-item>summary').click();
  expect(await card.getByRole('button',{name:'接受此项',exact:true}).isDisabled()).toBe(true);
  await card.getByLabel('验收意见 检查 1',{exact:true}).fill('已核对实际输出，符合预期');await card.getByRole('button',{name:'接受此项',exact:true}).click();
  await page.getByText('本版本的检查项已全部接受，可以完成任务的最终验收。',{exact:true}).waitFor();expect(service.detail(t).complete).toBe(true);expect(compactFinishes.get(t.id)).toBeUndefined();
 }finally{await page.close();}
},25000);

it.each(['切换任务','设为只读','离开任务'] as const)('stops further batch writes after %s while preserving a review already sent',async action=>{
 const t=compactTask(),page=await browser.newPage();page.setDefaultTimeout(7000);let writes=0,release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});let saved!:()=>void;const firstSaved=new Promise<void>(resolve=>{saved=resolve;});
 try{
  await page.route(`**/api/orchestration/acceptance/super/${t.id}/reviews`,async route=>{writes++;const response=await route.fetch();saved();await held;await route.fulfill({response});});
  await page.goto(base+'/tests/fixtures/acceptance.html?compact&target='+t.id);await page.getByRole('button',{name:'确认验收通过',exact:true}).click();await firstSaved;
  await page.getByRole('button',{name:action,exact:true}).click();release();
  if(action==='切换任务')await page.getByText('暂无检查记录',{exact:true}).waitFor();
  else{await page.getByText('3/3 项检查通过 · 1 项已人工确认',{exact:false}).waitFor();expect(await page.getByRole('button',{name:'确认验收通过',exact:true}).isDisabled()).toBe(true);}
  expect(writes).toBe(1);expect(service.detail(t).accepted).toBe(1);expect(compactFinishes.get(t.id)).toBeUndefined();
 }finally{release();await page.close();}
},25000);

it('offers no writable compact acceptance action in a read-only view',async()=>{
 const t=compactTask(),page=await browser.newPage();page.setDefaultTimeout(7000);let writes=0;page.on('request',request=>{if(request.method()==='POST')writes++;});
 try{
  await page.goto(base+'/tests/fixtures/acceptance.html?compact&readonly&target='+t.id);const confirm=page.getByRole('button',{name:'确认验收通过',exact:true});await confirm.waitFor();expect(await confirm.isDisabled()).toBe(true);
  await confirm.evaluate((button:HTMLButtonElement)=>button.click());await page.getByText('检查明细与补充证据',{exact:true}).click();const card=page.getByRole('article',{name:'检查 1',exact:true});await card.locator('.acceptance-item>summary').click();expect(await card.getByRole('button',{name:'接受此项',exact:true}).isDisabled()).toBe(true);expect(writes).toBe(0);expect(service.detail(t).reviews).toHaveLength(0);
 }finally{await page.close();}
},25000);
