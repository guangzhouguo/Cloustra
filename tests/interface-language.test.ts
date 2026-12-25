import {afterEach, expect, it, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {FILE_APPS, FILE_TYPES} from '../src/shared/file-manager';
import features from '../src/shared/application-features.json';
import {validateCodexDocumentFiles,validateCodexImageFiles} from '../src/client/codex-sync';
import {categories, claimStages, eventKinds, platforms} from '../src/shared/personal/domain';
import english from '../src/client/locales/en.json';
import {agentNotice,applyViewLanguage,changeInterfaceLanguage, connectInterfaceLanguage, interfaceLanguage, LANGUAGE_KEY, readInterfaceLanguage, uiText} from '../src/client/language';

afterEach(async () => {
  if (typeof document !== 'undefined') await changeInterfaceLanguage('zh-CN');
  vi.unstubAllGlobals();
});

it('uses the same English name for 小舱 in the assistant and other tools', () => {
  expect(english['小舱']).toBe('Clouie');
  for (const [source, label] of Object.entries(english)) {
    if (source.includes('小舱')) expect(label, source).toContain(english['小舱']);
  }
});

it('uses host and keychain terminology throughout the English interface', () => {
  expect(english['主机']).toBe('Host');
  expect(english['密码库口令']).toBe('Keychain password');
  expect(Object.values(english).filter(label => /\b(?:brain|passphrase|vault)\b/i.test(label))).toEqual([]);
});

it('keeps every placeholder when translating labels', () => {
  const slots = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort();
  const invalid = Object.entries(english).filter(([source, translated]) =>
    !translated.trim() || /[\p{Script=Han}]|<unk>|｜hy_/u.test(translated)
    || slots(source).join() !== slots(translated).join());
  expect(invalid).toEqual([]);
});

it('falls back to Chinese for unknown settings and can switch without browser storage', async () => {
  const blocked = () => { throw new Error('blocked'); };
  vi.stubGlobal('document', {documentElement: {}, title: 'My document'});
  vi.stubGlobal('localStorage', {getItem: () => 'unknown'});
  expect(readInterfaceLanguage()).toBe('zh-CN');
  vi.stubGlobal('localStorage', {getItem: blocked, setItem: blocked});
  expect(await changeInterfaceLanguage('en')).toBe(true);
  expect(uiText('设置')).toBe('Settings');
  expect(uiText('运行中')).toBe('Running');
  expect(uiText('任务已完成，未查看')).toBe('Completed, unread');
  expect(uiText('返回「{0}」', '设置 {1}')).toBe('Back to “设置 {1}”');
  expect(uiText('toString')).toBe('toString');
  expect(document.title).toBe('My document');
  expect(await changeInterfaceLanguage('zh-CN')).toBe(true);
  expect(uiText('设置')).toBe('设置');
});

it('applies a language change in another tab and stops listening on disconnect', async () => {
  let value = 'zh-CN';
  vi.stubGlobal('document', {documentElement: {}, title: '云舱 Cloustra · 个人工作台'});
  vi.stubGlobal('localStorage', {getItem: () => value, setItem: vi.fn()});
  vi.stubGlobal('window', new EventTarget());
  const disconnect = connectInterfaceLanguage();
  const change = () => window.dispatchEvent(Object.assign(new Event('storage'), {key: LANGUAGE_KEY}));
  value = 'en';
  change();
  await vi.waitFor(() => expect(interfaceLanguage()).toBe('en'));
  expect(document.title).toBe('Cloustra · Personal workspace');
  expect(localStorage.setItem).not.toHaveBeenCalled();
  disconnect();
  value = 'zh-CN';
  change();
  expect(interfaceLanguage()).toBe('en');
});

it.each(['en','zh-CN'] as const)('uses the desktop overlay language %s before first paint and while open', async language => {
  const other=language==='en'?'zh-CN':'en';
  const storage={getItem:vi.fn(()=>other),setItem:vi.fn()};
  const page={documentElement:{lang:'zh-CN',classList:{add:vi.fn()}},querySelectorAll:()=>[],title:'云舱 Cloustra · 个人工作台'};
  const view=Object.assign(new EventTarget(),{cloustraKeyringOverlay:{language}});
  runInNewContext(readFileSync('public/startup-language.js','utf8'),{window:view,document:page,localStorage:storage});
  expect(page.documentElement.classList.add).toHaveBeenCalledWith('keyring-overlay');
  expect(page.documentElement.lang).toBe(language);
  vi.stubGlobal('window',view);
  vi.stubGlobal('document',page);
  vi.stubGlobal('localStorage',storage);
  const mounts:string[]=[];
  let update:((next:'en'|'zh-CN')=>void)|undefined;
  const disconnect=connectInterfaceLanguage(()=>mounts.push(uiText('账号与密钥')),{
    language,onLanguage(listener){update=listener;return ()=>{update=undefined;};}
  });
  await vi.waitFor(()=>expect(mounts).toEqual([language==='en'?'Accounts and keys':'账号与密钥']));
  window.dispatchEvent(Object.assign(new Event('storage'),{key:LANGUAGE_KEY}));
  expect(interfaceLanguage()).toBe(language);
  update!(other);
  await vi.waitFor(()=>expect(interfaceLanguage()).toBe(other));
  expect(mounts).toHaveLength(1);
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
  disconnect();
  expect(update).toBeUndefined();
});

it('uses a shell language without storing it or translating interpolated user data', async () => {
  const setItem = vi.fn();
  vi.stubGlobal('document', {documentElement: {}, title: 'Untitled'});
  vi.stubGlobal('localStorage', {getItem: () => 'en', setItem});
  await applyViewLanguage();
  expect(uiText('复制 {0} 的{1}网址', '设置', uiText('开发版'))).toBe('Copy the Development URL for 设置');
  expect(uiText('删除好友 {0}？历史消息保留。', '消息')).toBe('Remove 消息 as a friend? Your chat history will be kept.');
  expect(uiText('命令执行')).toBe('Command execution');
  expect(uiText('请在本机配置 DeepSeek 模型凭据。')).toBe('Set up DeepSeek credentials on the host.');
  await applyViewLanguage('zh-CN');
  expect(uiText('命令执行')).toBe('命令执行');
  expect(setItem).not.toHaveBeenCalled();
});

it('translates direct connection, history and session errors',async()=>{
  vi.stubGlobal('document',{documentElement:{},title:'Fixture'});
  vi.stubGlobal('localStorage',{getItem:()=> 'en',setItem:vi.fn()});
  await applyViewLanguage();
  expect(agentNotice('Antigravity 未连接。')).toBe('Antigravity is not connected.');
  expect(agentNotice('无法核实此目录中的 Antigravity 桌面会话记录。')).toBe('Could not verify Antigravity chat history for this folder.');
  expect(agentNotice('仅显示部分可读取的 Antigravity 桌面消息。')).toBe('Only some Antigravity messages are available.');
  expect(agentNotice('仅显示 Antigravity 桌面记录中的用户消息和助手回复。')).toBe('Only your messages and assistant replies from Antigravity are shown.');
  expect(uiText('已保存，ZCode 桌面版尚未收录')).toBe('Saved, but not yet listed in the ZCode desktop app');
  expect(uiText('ZCode 桌面版已收录')).toBe('Listed in the ZCode desktop app');
  expect(agentNotice('ZCode 无法恢复原会话，请检查该会话是否仍可用。')).toBe('ZCode couldn’t resume this chat. Check that it’s still available in ZCode.');
  expect(agentNotice('ZCode 暂无可用模型。')).toBe('No ZCode models are available.');
  expect(agentNotice('暂时无法读取 ZCode 会话。')).toBe('Could not load ZCode chats.');
  expect(uiText('ZCode 未连接。')).toBe('ZCode is not connected.');
  expect(uiText('请在功能状态中重新连接 {0}。','ZCode')).toBe('Reconnect ZCode in Feature status.');
  expect(uiText('请在功能状态中重新连接 ZCode。')).toBe('Reconnect ZCode in Feature status.');
  expect(uiText('无法连接此文件夹对应的 ZCode 会话。')).toBe('Could not connect to the ZCode chat for this folder.');
  expect(uiText('可查看已有会话。')).toBe('You can view existing chats.');
  expect(uiText('发送第一条消息后，会话会保存到 {0}。','ZCode')).toBe('The chat will be saved in ZCode after you send your first message.');
  expect(uiText('此文件夹中没有可关联的 {0} 会话。','ZCode')).toBe('There are no ZCode chats to link in this folder.');
  expect(uiText('请先关联已有的 {0} 会话。','ZCode')).toBe('Link an existing ZCode chat first.');
});

it('suppresses desktop setup instructions returned by older hosts without touching user text',async()=>{
  vi.stubGlobal('document',{documentElement:{},title:'Fixture'});
  vi.stubGlobal('localStorage',{getItem:()=> 'zh-CN',setItem:vi.fn()});
  const old='请先在主机的 ZCode 中安装并启用云舱扩展。';
  await applyViewLanguage('zh-CN');
  expect(agentNotice(old)).toBe('请在功能状态中重新连接 ZCode。');
  expect(uiText('{0}',old)).toBe(old);
  await applyViewLanguage('en');
  expect(agentNotice('请在 ZCode 桌面版中允许云舱读写会话。')).toBe('Reconnect ZCode in Feature status.');
  expect(agentNotice(old)).toBe('Reconnect ZCode in Feature status.');
  expect(agentNotice('ZCode 没有接受这条消息。')).toBe('ZCode did not accept this message.');
  expect(agentNotice('已读取本地记录中 3 / 4 条可显示项目（仅最近部分）。')).toContain('Showing 3 of 4 local entries.');
});

it('localizes shared filter labels without translating stored values, names or paths', async()=>{
  vi.stubGlobal('document',{documentElement:{},title:'云舱工具窗口'});
  await applyViewLanguage('en');
  expect(document.title).toBe('Cloustra tools');
  const labels=[...FILE_TYPES.map(([,name])=>name),...FILE_APPS.flatMap(app=>[app.name,app.basis]),
    ...features.applications.flatMap(app=>[app.name,app.create,app.ai,app.limits]),
    ...categories,...claimStages,...eventKinds,...platforms];
  expect(labels.map(s=>uiText(s)).filter(s=>/\p{Script=Han}/u.test(s))).toEqual([]);
  expect(uiText('文件预览：{0}','表格/设置.xlsx')).toBe('File preview: 表格/设置.xlsx');
  expect(uiText('会话来源，当前{0}，{1}',uiText('经典'),'办公室')).toBe('Chat source, currently Classic, 办公室');
  expect(uiText('无法连接 云舱服务，请检查服务是否仍在运行。草稿会保留。')).not.toMatch(/\p{Script=Han}/u);
  await applyViewLanguage('zh-CN');
  expect(document.title).toBe('云舱工具窗口');
  expect(uiText('表格')).toBe('表格');
});

it('keeps the original file name in English and Chinese upload errors',async()=>{
  vi.stubGlobal('document',{documentElement:{},title:''});
  const file={name:'设置 {0}.png',size:51*1024*1024,type:'image/png'};
  await applyViewLanguage('en');
  expect(validateCodexDocumentFiles([file],0)).toBe('“设置 {0}.png” is larger than 50 MiB. Choose a smaller file.');
  expect(validateCodexImageFiles([file],0)).toBe('“设置 {0}.png” is larger than 20 MiB. Choose a smaller image.');
  await applyViewLanguage('zh-CN');
  expect(validateCodexImageFiles([file],0)).toBe('图片 设置 {0}.png 超过 20 MiB，请选择较小的图片。');
});

it('translates restored desktop download status while preserving the device name verbatim',()=>{
  const window={} as {setShellLanguage:(s:string)=>void;downloadStatus:(item:{state:string;target?:{name:string}})=>string};
  const document={documentElement:{lang:'zh-CN'},createTreeWalker:()=>({nextNode:()=>null}),querySelectorAll:()=>[]};
  runInNewContext(readFileSync('native/desktop/shell-language.js','utf8'),{window,document,NodeFilter:{SHOW_TEXT:4}});
  const item={target:{name:'设置 {1}'},state:'保存到 设置 {1} 未完成：连接中断'};
  const paused={...item,state:'保存到 设置 {1} 未完成：已暂停。请检查主机的下载文件夹权限后继续保存。'};
  window.setShellLanguage('en');
  expect(window.downloadStatus(paused)).toBe('Couldn’t finish saving to 设置 {1}. Paused. Check the host’s Downloads folder permissions before resuming.');
  expect(window.downloadStatus(item)).toBe('Couldn’t finish saving to 设置 {1}. Connection lost');
  expect(window.downloadStatus({state:'已保存到此设备'})).toBe('Saved on this device');
  window.setShellLanguage('zh-CN');
  expect(window.downloadStatus(item)).toBe(item.state);
  expect(window.downloadStatus(paused)).toBe(paused.state);
});
