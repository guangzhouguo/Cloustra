import { afterEach, expect, it, vi } from 'vitest';
import { applicationActionPath, applicationSessionPath, butlerChatEndpoint, initialApplication, initialApplicationSession, rememberApplication, rememberApplicationSession, isApplicationId, notifyNativeReady, showApplication } from './application-routing';
import { readSessionPrefix } from './session-pages';

afterEach(() => vi.unstubAllGlobals());

it('opens a named local workspace from a fresh link without accepting arbitrary destinations', () => {
  expect(initialApplication('?app=paint')).toBe('paint');
  expect(initialApplication('?app=codex&v=uw-visible')).toBe('codex');
  expect(initialApplication('?app=zcode')).toBe('zcode');
  expect(initialApplication('')).toBe('butler');
  expect(initialApplication('?app=https://untrusted.example')).toBe('butler');
});

it('only permits the Butler composer to dispatch to the Butler chat endpoint', () => {
  expect(butlerChatEndpoint('butler')).toBe('/api/chat');
  for (const app of ['chatgpt', 'codex', 'zcode'] as const) expect(() => butlerChatEndpoint(app)).toThrow();
});

it('keeps session and context requests under the selected application', () => {
  expect(applicationSessionPath('zcode', 'same/id')).toBe('/api/apps/zcode/sessions/same%2Fid');
  expect(applicationSessionPath('codex', 'same/id')).toBe('/api/apps/codex/sessions/same%2Fid');
  expect(applicationActionPath('zcode', 'context')).toBe('/api/apps/zcode/context');
  expect(applicationActionPath('codex', 'open')).toBe('/api/apps/codex/open');
  expect(isApplicationId('https://untrusted.example')).toBe(false);
});

it('uses only fixed app identifiers in the native bridge and hides it for local apps', () => {
  const messages: unknown[] = [];
  vi.stubGlobal('window', { webkit: { messageHandlers: { butlerApps: { postMessage: (message: unknown) => messages.push(message) } } } });
  expect(showApplication('chatgpt')).toBe(true);
  expect(showApplication('zcode')).toBe(false);
  expect(showApplication('codex')).toBe(false);
  expect(showApplication('butler')).toBe(false);
  expect(messages).toEqual([{ action: 'show', app: 'chatgpt' }, { action: 'hide' }, { action: 'hide' }, { action: 'hide' }]);
});

it('loads every requested page from the selected application with search and archived filtering', async () => {
  const urls: URL[] = [];
  const items = Array.from({ length: 70 }, (_, index) => ({ id: `zcode-${index}`, provider: 'zcode' }));
  vi.stubGlobal('fetch', async (path: string) => {
    const url = new URL(path, 'http://localhost'); urls.push(url);
    const offset = Number(url.searchParams.get('offset'));
    const limit = Math.min(20, Number(url.searchParams.get('limit')));
    return Response.json({ items: items.slice(offset, offset + limit), total: items.length, offset, limit, scope: 'ZCode', observedAt: '2026-10-09T00:00:00Z' });
  });
  const page = await readSessionPrefix('原会话', 65, undefined, 'zcode', 'all');
  expect(page.items).toEqual(items.slice(0, 65));
  expect(urls.length).toBe(4);
  for (const url of urls) {
    expect(url.pathname).toBe('/api/apps/zcode/sessions');
    expect(url.searchParams.get('search')).toBe('原会话');
    expect(url.searchParams.get('archived')).toBe('all');
  }
});

it('announces native readiness without passing URLs or secrets', () => {
  const messages: unknown[] = [];
  vi.stubGlobal('window', { webkit: { messageHandlers: { butlerApps: { postMessage: (message: unknown) => messages.push(message) } } } });
  notifyNativeReady();
  expect(messages).toEqual([{ action: 'ready' }]);
});

it('selects a pending native app only after listeners are installed, and local history never reopens it', async () => {
  const { listenToNativeApplications } = await import('./application-routing');
  const surface = new EventTarget();
  const messages: unknown[] = [];
  let selected = 'butler';
  Object.assign(surface, { webkit: { messageHandlers: { butlerApps: { postMessage: (message: { action: string }) => {
    messages.push(message);
    if (message.action === 'ready') surface.dispatchEvent(new CustomEvent('butler-select-app', { detail: { id: 'zcode' } }));
  } } } } });
  vi.stubGlobal('window', surface);
  const cleanup = listenToNativeApplications(id => { selected = id; showApplication(id); });
  expect(selected).toBe('zcode');
  surface.dispatchEvent(new CustomEvent('butler-local-history'));
  expect(selected).toBe('zcode');
  expect(messages).toEqual([{ action: 'ready' }, { action: 'hide' }, { action: 'hide' }]);
  surface.dispatchEvent(new CustomEvent('butler-select-app', { detail: { id: 'https://untrusted.example' } }));
  expect(selected).toBe('zcode');
  cleanup();
  surface.dispatchEvent(new CustomEvent('butler-select-app', { detail: { id: 'chatgpt' } }));
  expect(selected).toBe('zcode');
});

it('opens connection settings from the native request after installing listeners and removes them on cleanup',async()=>{
 const {listenToNativeApplications}=await import('./application-routing');
 const surface=new EventTarget();let opened=0;
 Object.assign(surface,{webkit:{messageHandlers:{butlerApps:{postMessage:(message:{action:string})=>{if(message.action==='ready')surface.dispatchEvent(new Event('cloustra-open-connections'));}}}}});
 vi.stubGlobal('window',surface);
 const cleanup=listenToNativeApplications(()=>{},()=>{opened++;});
 expect(opened).toBe(1);cleanup();surface.dispatchEvent(new Event('cloustra-open-connections'));expect(opened).toBe(1);
});

function tabStorage() {
  const entries=new Map<string,string>();
  return {entries,getItem:(key:string)=>entries.get(key)??null,setItem:(key:string,value:string)=>{entries.set(key,value);}};
}
it('restores this tab’s workspace and selected session after page reload, with explicit links winning',()=>{
  const tab=tabStorage();const thread='01a12024-5c7c-7f71-acc6-6c3019bc917c';
  rememberApplication('codex',tab);rememberApplicationSession('codex',thread,tab);
  expect(initialApplication('',tab)).toBe('codex');expect(initialApplicationSession('codex',tab)).toBe(thread);
  expect(initialApplication('?app=zcode',tab)).toBe('zcode');expect(initialApplication('?app=butler',tab)).toBe('butler');
  expect(initialApplicationSession('zcode',tab)).toBeNull();expect(initialApplication('',tabStorage())).toBe('butler');
  expect([...tab.entries.values()]).toEqual(['codex',thread]);
});
it('keeps session restoration within validated app-specific identifiers and tolerates blocked storage',()=>{
  const tab=tabStorage();
  rememberApplicationSession('codex','https://untrusted.example',tab);expect(initialApplicationSession('codex',tab)).toBeNull();
  rememberApplicationSession('zcode','task-id::0123456789abcdef',tab);expect(initialApplicationSession('zcode',tab)).toBe('task-id::0123456789abcdef');
  const blocked={getItem:()=>{throw Error('blocked');},setItem:()=>{throw Error('blocked');}};
  expect(()=>rememberApplication('codex',blocked)).not.toThrow();expect(initialApplication('',blocked)).toBe('butler');expect(initialApplicationSession('codex',blocked)).toBeNull();
});
