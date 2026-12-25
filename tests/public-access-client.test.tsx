import {IDBFactory} from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import * as api from '../src/client/api';
import * as mobile from '../src/client/MobileAccess';

const invite = 'a'.repeat(43);
it.each(['7','01234','我的密码','a'.repeat(256)])('allows custom password lengths in browser pairing (%#)',password=>{
  const html=renderToStaticMarkup(<mobile.PublicPairingForm invite="" deviceName="My iPad" pending={false} mode="password" password={password} onMode={()=>{}} onPassword={()=>{}} onInvite={()=>{}} onDeviceName={()=>{}} onPair={()=>{}}/>);
  expect(html).not.toContain('disabled=""');
  const input=html.match(/<input[^>]+id="public-pair-password"[^>]*>/)?.[0];
  expect(input).toBeTruthy();
  expect(input).not.toMatch(/maxlength|pattern=/i);
});
it('offers password pairing alongside invites and sends it only in the request body', async () => {
  const html = renderToStaticMarkup(<mobile.PublicPairingForm invite="" deviceName="My iPad" pending={false} mode="password" password="a long connection phrase" onMode={()=>{}} onPassword={()=>{}} onInvite={()=>{}} onDeviceName={()=>{}} onPair={()=>{}}/>);
  expect(html).toContain('连接密码');
  expect(html).toContain('一次性邀请');
  expect(html).toMatch(/autocomplete="current-password"/i);
  expect(html).not.toContain('disabled=""');
  const sent: { path: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => { sent.push({path,init}); return Response.json({paired:true}); });
  await api.apiPairPassword('a long connection phrase', 'My iPad');
  expect(sent[0].path).toBe('/api/mobile/pair');
  expect(JSON.parse(String(sent[0].init.body))).toEqual({password:'a long connection phrase',deviceName:'My iPad'});
  expect(new Headers(sent[0].init.headers).has('X-Butler-Token')).toBe(false);
});
afterEach(() => { api.clearAccess(); api.setAccessMode?.('local'); vi.unstubAllGlobals(); });

it('removes invitation fragments immediately while retaining the token only in memory', () => {
  const location = new URL(`https://124.222.223.85/?view=phone#invite=${invite}`);
  let replacement: string | URL | null | undefined;
  const history = { state: { page: 'phone' }, replaceState: (_state: unknown, _title: string, url?: string | URL | null) => { replacement = url; } };
  expect(mobile.consumePublicInvite(location, history)).toBe(invite);
  expect(replacement).toBe('/?view=phone');
});

it('leaves only complete mobile navigation fragments for tab restoration', () => {
  const history = {state:null, replaceState:vi.fn()};
  for(const hash of ['#mobile-tab=town','#mobile-tab=me','#mobile-view=discover,dark,classic']){
    expect(mobile.consumePublicInvite(new URL('https://example.com/'+hash),history)).toBe('');
  }
  expect(history.replaceState).not.toHaveBeenCalled();
  expect(mobile.consumePublicInvite(new URL('https://example.com/#mobile-tab=town&invite='+invite),history)).toBe('');
  expect(history.replaceState).toHaveBeenCalledWith(null,'','/');
});

it('strips malformed invitation fragments and refuses query tokens or repeated credentials', () => {
  for (const hash of ['#invite=123456', `#invite=${invite}&invite=${invite}`, `#invite=${invite}&extra=secret`]) {
    let replacement: unknown;
    expect(mobile.consumePublicInvite(new URL(`https://example.com/${hash}`), { state: null, replaceState: (_state, _title, url) => { replacement = url; } })).toBe('');
    expect(replacement).toBe('/');
  }
  expect(mobile.consumePublicInvite(new URL(`https://example.com/?invite=${invite}`), { state: null, replaceState: () => {} })).toBe('');
});

it('offers public invitation pairing without a numeric code or private-network prerequisite', () => {
  const html = renderToStaticMarkup(<mobile.PublicPairingForm invite={invite} deviceName="我的 iPhone" pending={false} onInvite={() => {}} onDeviceName={() => {}} onPair={() => {}}/>);
  expect(html).toContain('连接此设备');
  expect(html).toContain('type="password"');
  expect(html).not.toContain('Tailscale');
  expect(html).not.toContain('配对码');
  expect(html).not.toContain('disabled=""');
  const empty = renderToStaticMarkup(<mobile.PublicPairingForm invite="123456" deviceName="iPhone" pending={false} onInvite={() => {}} onDeviceName={() => {}} onPair={() => {}}/>);
  expect(empty).toContain('disabled=""');
});

it('submits public invitations only in the pairing POST body without a prior workspace token', async () => {
  const sent: { path: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => { sent.push({ path, init }); return Response.json({ paired: true }); });
  api.setToken('old-token');
  expect(await api.apiPairInvite(invite, 'Phone')).toEqual({ paired: true });
  expect(sent[0].path).toBe('/api/mobile/pair');
  expect(sent[0].init.credentials).toBe('same-origin');
  expect(new Headers(sent[0].init.headers).has('X-Butler-Token')).toBe(false);
  expect(JSON.parse(String(sent[0].init.body))).toEqual({ invite, deviceName: 'Phone' });
});

it('keeps the public event URL free of bearer and CSRF credentials after logout', () => {
  api.setAccessMode('public');
  expect(api.serviceEventsUrl('https://124.222.223.85/#invite=secret', 'session-csrf').href).toBe('wss://124.222.223.85/events');
  api.clearAccess();
  expect(api.serviceEventsUrl('https://124.222.223.85/', 'session-csrf').href).toBe('wss://124.222.223.85/events');
  api.setAccessMode('remote');
  expect(api.serviceEventsUrl('https://mac.tailnet.ts.net/', 'local-csrf').href).toBe('wss://mac.tailnet.ts.net/events?token=local-csrf');
});

it('does not expose file bytes to legacy routes when public transfer support is unavailable', async () => {
  vi.stubGlobal('indexedDB',new IDBFactory());
  api.setAccessMode('public'); api.setToken('session-csrf');
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (path: string) => { calls.push(path); return Response.json({ error: 'Unsupported' }, { status: 404 }); });
  await expect(api.uploadCodexImage(new File(['private bytes'], 'test.png', { type: 'image/png' }))).rejects.toThrow();
  expect(calls).toEqual(['/api/upload-transfers']);
});

it('keeps offline password entry editable and only shows connecting while a request is pending',()=>{
  const props={invite:'',deviceName:'Phone',mode:'password' as const,password:'abc',onInvite:()=>{},onDeviceName:()=>{},onPassword:()=>{},onPair:()=>{}};
  const offline=renderToStaticMarkup(<mobile.PublicPairingForm {...props} pending={false} available={false}/>);
  expect(offline).not.toContain('正在连接');expect(offline).not.toContain('readOnly=""');expect(offline).toContain('value="abc"');
  const pending=renderToStaticMarkup(<mobile.PublicPairingForm {...props} pending/>);
  expect(pending).toContain('正在连接');expect(pending).toContain('aria-busy="true"');expect(pending).toContain('readOnly=""');expect(pending).toContain('value="abc"');
});
