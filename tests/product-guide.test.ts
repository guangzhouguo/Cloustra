import {expect,it} from 'vitest';
import {spawnSync} from 'node:child_process';
import en from '../src/client/locales/en.json';
import {discoverGuide,guideInstructions,guideTool,productHelp,uwGuide,portableProductGuide,sessionGuideText,sessionTopics} from '../src/shared/product-guide.js';
import {callTool,toolDefinitions} from '../src/server/tools.js';
import {buildUwPrompt,uwPatch} from '../src/server/uw/driver.js';
import type {UwDecisionInput} from '../src/shared/uw.js';

async function lookup(query:string){
 return await callTool('cloustra_help',{query}) as {
   topics:{id:string;description:string;tools:string[]}[];index?:{id:string}[];instructions:string;
 };
}
it('resolves local names and mixed languages to the same English product definition',async()=>{
 const reference=await lookup('Magic Space');
 expect(reference.topics.map(t=>t.id)).toEqual(['mspace']);
 expect(reference.topics[0].description).toMatch(/file/i);
 for(const query of ['把这个放进M空间吧','放到 Ｍ　空間','在 M 区里找 PDF','M-space','m SPACE','Mスペースに保存','M 스페이스','espacio mágico','espace magique','Save the PDF 到魔法空间']){
   expect((await lookup(query)).topics).toEqual(reference.topics);
 }
 expect((await lookup('云舱的我的办公室和大脑')).topics.map(t=>t.id)).toEqual(expect.arrayContaining(['cloustra','office','brain']));
 expect((await lookup('open the background tabs in Cloustra')).topics.map(t=>t.id)).toContain('browser');
 expect((await lookup('M 空间 M Space')).topics).toHaveLength(1);
});
it('finds Clouie by its English or Chinese name and preserves the help topic ID', async () => {
 const chinese=await lookup('小舱');
 expect(chinese.topics).toMatchObject([{id:'copilot',name:'Clouie',zh:'小舱'}]);
 expect((await lookup('How do I talk to Clouie?')).topics).toEqual(chinese.topics);
 expect((await lookup('Microsoft Copilot')).topics).toEqual([]);
});
it('distinguishes ambiguous keys and never returns private query data or unregistered operations',async()=>{
 const term=await lookup('帮我查账号密钥 example@invalid.test');
 expect(term.topics[0].id).toBe('account-keys');
 expect(term.topics[0].description).toMatch(/clarify/i);
 expect(term.topics[0].tools).toEqual([]);
 expect(JSON.stringify(term)).not.toContain('example@');
 const vault=await lookup('密码与凭证');
 expect(vault.topics[0].tools).toContain('butler_credentials_list');
 expect((await lookup('model API key')).topics[0].id).toBe('model-key');
 expect((await lookup('我的收信密钥')).topics[0].id).toBe('inbox-keys');
 expect((await lookup('小舱，怎么把主机文件库的文件带到项目里的 M 空间？')).topics.map(t=>t.id)).toEqual(['copilot','files','project','mspace']);
 for(const query of ['章鱼大脑','主机','Host','Octopus Brain']){
  expect((await lookup(query)).topics[0]).toMatchObject({id:'brain',name:'Host',zh:'主机'});
 }
 expect((await lookup('主脑额度')).topics[0].id).toBe('quota');
 expect((await lookup('office365, Microsoft Office, brainstem, class sessionStorage, new space')).topics).toHaveLength(0);
 const unknown=await lookup('未知词XYZ-private');
 expect(unknown.index?.length).toBeGreaterThan(8);
 expect(JSON.stringify(unknown)).not.toContain('XYZ-private');
 expect(JSON.stringify(unknown).length).toBeLessThan(2400);
 await expect(callTool('cloustra_help',{query:'x'.repeat(3000)})).rejects.toThrow();
 await expect(callTool('cloustra_help',{query:'M 空间',sessionId:'not-authorized'})).rejects.toThrow();
 expect(toolDefinitions.filter(tool=>tool.name==='cloustra_help')).toHaveLength(1);
});
it('gives UW only locally matched definitions from this turn and respects the user language',()=>{
 const task={threadId:'scoped',round:0,text:'请解释 M 空间',attachmentIds:[]};
 const data={task,history:[],original:{title:'title',cwd:'/project',coverageNote:'',text:'密码与凭据'},results:[]} as unknown as UwDecisionInput;
 const first=buildUwPrompt(data);
 expect(first).toContain('Magic Space');
 expect(first).not.toContain('butler_credentials_list');
 expect(first).toContain(task.text);
 expect(buildUwPrompt({...data,task:{...data.task,text:'Hello'}})).not.toContain('Magic Space');
 expect(JSON.stringify(uwPatch('/project'))).toContain('language');
});
it('provides a portable English guide with key Chinese terms but no host tools',async()=>{
 const guide=portableProductGuide();
 expect(guide).toContain('Magic Space (M 空间)');
 expect(guide).toContain('Account keys (账号密钥)');
 const core=portableProductGuide(true);
 expect(core).toContain('返回原设备');
 expect(core).toContain('Personal keychain');
 expect(core).not.toMatch(/butler_|cloustra_help|\/Users\/|Cloustra Meetings/);
 expect(core.length).toBeLessThan(guide.length);
 expect(guide).not.toMatch(/butler_|cloustra_help|\/Users\//);
 const index=(await lookup('')).index!;
 expect(guide.match(/^## /gm)).toHaveLength(index.length);
 for(const {id} of index)expect((await lookup(id)).topics[0]?.id).toBe(id);
});
it('serves standalone read-only help without linking a host or granting session access',()=>{
 const requests=[
  {method:'tools/list'},
  {method:'initialize',params:{protocolVersion:'2025-06-18'}},
  {method:'tools/list'},
  {method:'tools/call',params:{name:'cloustra_help',arguments:{query:'雲艙和帳號金鑰'}}},
  {method:'tools/call',params:{name:'butler_credentials_list',arguments:{}}},
  {method:'tools/call',params:{name:'cloustra_help',arguments:{query:'private-test',host:'not-allowed'}}},
 ];
 const child=spawnSync(process.execPath,['--import','tsx','src/server/guide-stdio.ts'],{
  input:requests.map((req,id)=>JSON.stringify({...req,id,jsonrpc:'2.0'})).join('\n')+'\n',encoding:'utf8',timeout:10000});
 expect(child.status).toBe(0);
 expect(child.stdout).not.toContain('private-test');
 const replies=child.stdout.trim().split('\n').map(line=>JSON.parse(line));
 expect(replies[0].error.code).toBe(-32000);
 expect(replies[1].result.instructions).toContain('cloustra_help');
 expect(replies[1].result.instructions).toContain(guideInstructions);
 expect(replies[2].result.tools.map((t:{name:string})=>t.name)).toEqual(['cloustra_help']);
 expect(JSON.parse(replies[3].result.content[0].text).topics).toMatchObject([{id:'cloustra',tools:[]},{id:'account-keys',tools:[]}]);
 expect(replies[4].error.code).toBe(-32602);
 expect(replies[5].result.isError).toBe(true);
});


it('uses the same public account basics before lookup in every guide and distinguishes a menu from an ambiguous key',()=>{
 for(const entry of [guideInstructions,discoverGuide,guideTool.description,portableProductGuide(),JSON.stringify(uwPatch('/project'))]){
  expect(entry).toContain('账号与密钥');
  expect(entry).toMatch(/host unlock/i);
 }
 for(const q of ['账号与密钥在哪','Accounts and keys','个人密码串','Personal keychain','查一下我保存的 SSH 密码','密碼與憑證']){
  expect(uwGuide(q).map(t=>t.id)).toEqual(['vault']);
 }
 expect(uwGuide('账号密钥')[0].id).toBe('account-keys');
 expect(uwGuide('云舱的账号与密钥在哪').map(t=>t.id)).toEqual(['cloustra','vault']);
 expect(uwGuide('解锁个人密码串').map(t=>t.id)).toEqual(['vault']);
});
it('separates lock, web handoff, SSH and me-only operations without adding any capability',()=>{
 const enabled=[{name:'butler_host_unlock'},{name:'butler_credentials_list'},{name:'butler_ssh_run'},{name:'cloustra_browser_act'}];
 for(const q of ['主机解锁','帮我解锁这台 Mac','cloustra-host-unlock','唤醒电脑','unlock the host','Mac 锁屏了']){
  const lock=productHelp({query:q},enabled).topics.find(t=>t.id==='host-unlock');
  expect(lock?.tools).toContain('butler_host_unlock');
  expect(lock?.description).toMatch(/once/i);
  expect(productHelp({query:q}).topics[0].tools).toEqual([]);
 }
 expect(productHelp({query:'账号与密钥'},enabled).topics[0].tools).toEqual(['butler_credentials_list','butler_ssh_run']);
 expect(productHelp({query:'网页代填'},enabled).topics[0].tools).toEqual(['cloustra_browser_act']);
 expect(uwGuide('网页代填')[0].description).toContain('HTTPS');
 expect(uwGuide('怎么把网页交还给Agent？')[0].id).toBe('browser');
 expect(uwGuide('解锁码在哪').some(t=>t.id==='host-unlock')).toBe(false);
});
it('keeps canonical terms in sync with localized labels and recognizes supported workflows',()=>{
 const index=productHelp({}).index!;
 for(const t of index){
  const label=(en as Record<string,string>)[t.zh];
  for(const q of [t.name,t.zh,...label?[label]:[]])expect(uwGuide(q).map(x=>x.id),q).toEqual([t.id]);
 }
 for(const [label,id] of Object.entries({'账号与密钥':'vault','个人密码串':'vault','主机文件库':'files','我的设备':'devices','云舱助手':'uw','会话交互':'uw','文件同步':'file-sync','云舱会议':'meetings','消息与好友':'messages','邮箱':'mail','设备与连接':'devices','模型账号与额度':'quota','账户与额度':'quota'})){
  for(const q of [label,(en as Record<string,string>)[label]])expect(uwGuide(q).map(t=>t.id),q).toEqual([id]);
 }
 expect(uwGuide('Show my sessions')[0].id).toBe('session');
 expect(uwGuide('触角')[0].id).toBe('antenna');
 expect(uwGuide('M空间')[0].description).toContain('复制并打开 M 空间');
});
it('keeps independent later mentions, including the final question, and bounds the context',()=>{
 const ids=(text:string)=>uwGuide(text).map(t=>t.id);
 expect(ids('会话交互和会话有什么区别')).toEqual(['uw','session']);
 expect(ids('主脑额度用完了，怎样更换主脑？')).toEqual(['quota','brain']);
 expect(ids('在云舱的项目会话里，我从 M 空间切回办公室，怎么查看账号密钥？')).toEqual(['cloustra','session','mspace','office','account-keys']);
 const long=ids('云舱 项目 会话 M空间 小舱 设备空间 后台网页，如何主机解锁？');
 expect(long).toContain('host-unlock');
 expect(long.length).toBeLessThanOrEqual(5);
});
it('keeps unrelated words out of UW and still accepts short explicit product lookups',()=>{
 for(const q of ['帮我列出今天待处理的邮件','办公室的 Wi-Fi 连不上','解释天线的辐射原理','解释人类大脑的工作原理','How does a radio antenna work?','如何配置天气服务的 API Key','How to rotate a weather API key?','Change my email address','sessionStorage','MspaceX']){
  expect(uwGuide(q),q).toEqual([]);
 }
 expect(uwGuide('如何设置模型 API Key')[0].id).toBe('model-key');
 expect(productHelp({query:'API Key'}).topics[0].id).toBe('model-key');
 expect(uwGuide('查看云舱的待处理')[1].id).toBe('uw');
});

it('makes the basic workflow available before any question, including the actual browser commands',()=>{
 for(const entry of [guideInstructions,discoverGuide,guideTool.description,portableProductGuide(),JSON.stringify(uwPatch('/project'))]){
  for(const label of ['账号与密钥','主机解锁','M 空间','云舱浏览器','后台网页','接管到本机','返回原设备','返回会话'])expect(entry).toContain(label);
 }
 for(const q of ['云舱浏览器','Cloustra Browser','网页接管','接管到本机','接手登录','返回原设备','返回原所属','交还 Agent','返回会话','Back to chat','Move here','Return to original device']){
  expect(uwGuide(q).map(t=>t.id),q).toEqual(['browser']);
 }
 const result=productHelp({query:'云舱浏览器'});
 expect(result.topics[0].description).toContain('返回原设备');
 expect(result.topics[0].tools).toEqual([]);
 expect(uwGuide('交还 Agent')[0].description).toMatch(/sign.in/i);
});

it('keeps the public Mspace definition separate from the user message',()=>{
 for(const query of ['你不知道云舱的Mspace?', 'How do I save to Mspace?']){
  const reference=sessionGuideText(sessionTopics(query));
  expect(reference).toContain('Magic Space (M 空间)');
  expect(reference).not.toContain(query);
 }
});

it('understands the in-session tool names and the Chinese labels without an installed tool',()=>{
 const ids=(q:string)=>sessionTopics(q).map(t=>t.id);
 for(const q of ['Agent 任务网页','AGENT task page','打开云舱的浏览器','cloustra_browser_open','cloustra_browser_act','cloustra-task-browser.mjs','mcp__mac_butler_sessions__cloustra_browser_close']){
  expect(ids(q),q).toContain('browser');
 }
 for(const q of ['云舱介绍数据库','云舱的命令行工具','Cloustra CLI','云舱MCP工具','cloustra_help','云舱产品词表']){
  expect(ids(q),q).toEqual(['tools']);
 }
 expect(ids('办公中心和办公楼')).toEqual(['office']);
 expect(ids('功能状态')).toEqual(['connection']);
 expect(ids('请解释 antenna_read 和 butler_mail_read')).toEqual(['antenna','mail']);
 expect(ids('请解释 butler_host_unlock')).toEqual(['host-unlock']);
 expect(ids('mycloustra_browser_openx')).not.toContain('browser');
 expect(ids('How does a browser use a CLI?')).toEqual([]);
 expect(ids('帮我查询数据库里面的内容')).toEqual([]);
 expect(productHelp({query:'云舱浏览器'}).topics[0].tools).toEqual([]);
 const available=[{name:'cloustra_browser_act'},{name:'cloustra_browser_close'},{name:'unrelated'}];
 expect(productHelp({query:'Agent 任务网页'},available).topics[0].tools).toEqual(available.slice(0,2).map(t=>t.name));
});

it('teaches discovery before a lookup and describes the authorized same-host CLI fallback',()=>{
 for(const surface of [guideInstructions,discoverGuide,guideTool.description,JSON.stringify(uwPatch('/project'))]){
  expect(surface).toContain('cloustra_browser_open');
  expect(surface).toContain('Agent 任务网页');
 }
 for(const surface of [discoverGuide,guideTool.description]){
  for(const label of ['协作楼','触角','云舱工具','设备空间','邮箱'])expect(surface).toContain(label);
 }
 for(const query of ['云舱浏览器','云舱 CLI']){
  const answer=sessionGuideText(sessionTopics(query));
  expect(answer).toContain('cloustra-task-browser.mjs');
  expect(answer).toContain('sessionId');
  expect(answer).toContain('Computer Use');
  expect(answer).not.toMatch(/\/Users\/|taskToken/);
 }
});

it('selects the current question after long pasted material without quoting it back',()=>{
 const text='private-material '.repeat(3000)+'最后解释下云舱的Mspace，怎么打开 Agent 任务网页？';
 const topics=sessionTopics(text);
 expect(topics.map(t=>t.id)).toEqual(['cloustra','mspace','browser']);
 expect(JSON.stringify(topics)).not.toMatch(/private-material|最后解释/);
});

it('pairs every English feature with its Chinese definition for both language settings',()=>{
 const zh=portableProductGuide(false,'zh-CN'),en=portableProductGuide(false,'en');
 expect(zh.startsWith('# 云舱产品词表')).toBe(true);
 expect(en.startsWith('# Cloustra product glossary')).toBe(true);
 for(const {id,name,zh:label} of productHelp({}).index!){
  const english=productHelp({query:name}).topics;
  expect(english.map(t=>t.id),name).toEqual([id]);
  expect(productHelp({query:label}).topics,label).toEqual(english);
  const [topic]=english;
  expect(topic.zhDescription).toMatch(/\p{Script=Han}/u);
  expect(zh).toContain(topic.zhDescription);
  expect(en).toContain(topic.description);
 }
 for(const q of ['Cloustra tools','云舱的 MCP 工具','云舱 CLI']){
  const known=[{name:'antenna_list'},{name:'cloustra_browser_open'},{name:'unrelated'}];
  expect(productHelp({query:q},known).topics[0].tools.sort()).toEqual(['antenna_list','cloustra_browser_open']);
  expect(productHelp({query:q}).topics[0].tools).toEqual([]);
 }
});

it('recognizes mixed-language commands and lists only actual tools in the current integration',async()=>{
 const request='在 Collaboration 里查找 Mspace 和 Agent task page';
 expect(sessionTopics(request).map(t=>t.id)).toEqual(['collaboration','mspace','browser']);
 const g=await lookup('云舱的命令行工具');
 expect(g.topics[0].tools).toContain('antenna_read');
 expect(g.topics[0].tools).not.toContain('cloustra_browser_open');
 for(const tool of toolDefinitions.filter(t=>/^(antenna|butler)_/.test(t.name))){
  const matches=productHelp({query:tool.name},[tool]).topics;
  expect(matches.length,tool.name).toBe(1);
  expect(matches[0].tools).toEqual([tool.name]);
 }
});
