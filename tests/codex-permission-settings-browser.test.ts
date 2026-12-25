import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

it.each([true,false])('saves permissions with a named profile %s, reloads and preserves other sessions on a phone',async namedProfile=>{
  const cacheDir=await mkdtemp(join(tmpdir(),'uw-permission-vite-'));
  const server=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(6000);
    const state=new Map<string,string>(),writes:unknown[]=[];let legacy=false;
    await page.route('**/api/**',route=>{
      const request=route.request(),path=new URL(request.url()).pathname,id=path.match(/\/sessions\/([^/]+)\/settings$/)?.[1];
      if(!id)return route.fulfill({status:404,json:{error:'not supported'}});
      if(path.startsWith('/api/workspace/'))return route.fulfill({json:{threadId:id,sessionId:`app-${id}`,projectId:'project',title:'测试',agent:'codex',collaboration:'no_execute',revision:0,collaborationConnected:false,agents:[{id:'codex',name:'GPT',available:true}]}});
      if(request.method()==='POST'){const body=request.postDataJSON();writes.push({threadId:id,...body});state.set(id,body.permissionMode);}
      const mode=state.get(id)??(!namedProfile&&id==='thread-a'?'full-access':'workspace');
      const settings={threadId:id,model:'native-model',reasoningEffort:'high',revision:(mode==='full-access'?'b':'a').repeat(64),canEdit:true,models:[{id:'native',model:'native-model',displayName:'Native Model',description:'',defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high',description:''}]}],...legacy?{}:{permissions:{mode,profileId:namedProfile||state.has(id)?mode==='full-access'?':danger-full-access':':workspace':null,approvalPolicy:mode==='full-access'?'never':'on-request',canEdit:true,options:[{id:'workspace',label:'工作区访问',description:'需要额外权限时请求审批'},{id:'full-access',label:'完全访问',description:'允许访问主机文件和网络，执行操作无需审批。'}]}}};
      return route.fulfill({json:request.method()==='POST'?{threadId:id,status:'updated',settings}:settings});
    });
    await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/agent-settings.html`);
    const permission=page.getByRole('combobox',{name:'权限模式',exact:true});
    await expect.poll(()=>permission.isEnabled()).toBe(true);expect(await permission.inputValue()).toBe(namedProfile?'workspace':'full-access');
    expect(writes).toEqual([]);
    if(namedProfile)await permission.selectOption('full-access');
    else await page.getByRole('button',{name:'保存当前权限',exact:true}).click();
    await expect.poll(()=>permission.inputValue()).toBe('full-access');
    await expect.poll(()=>page.locator('span.codex-session-settings-notice').innerText()).toContain('已同步');
    expect(writes).toEqual([{threadId:'thread-a',revision:(namedProfile?'a':'b').repeat(64),permissionMode:'full-access'}]);
    await page.reload();await expect.poll(()=>permission.inputValue()).toBe('full-access');
    expect(await page.locator('.codex-permission-setting').innerText()).toContain('无需审批');
    expect(await permission.evaluate(element=>element.getBoundingClientRect().right<=window.innerWidth)).toBe(true);
    await mkdir('.local',{recursive:true});await page.screenshot({path:'.local/permission-settings-phone.png',fullPage:true});
    await page.getByRole('button',{name:'切换测试会话'}).click();await expect.poll(()=>permission.inputValue()).toBe('workspace');
    expect(state.has('thread-b')).toBe(false);
    legacy=true;await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
    await expect.poll(()=>permission.isDisabled()).toBe(true);expect(await page.getByRole('combobox',{name:'模型',exact:true}).isEnabled()).toBe(true);
    expect(writes).toHaveLength(1);
  }finally{await browser.close();await server.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
