import { DatabaseSync } from 'node:sqlite';
import { linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync, realpathSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionImages } from '../src/server/session-images.js';
import { assistantImageSources } from '../src/server/adapters/codex-images.js';
import type { SessionDetail, SessionImageSource } from '../src/shared/types.js';
import {WorkspaceStore} from '../src/server/agent-workspace.js';
import {AppWorkspaceService} from '../src/server/app-workspace-service.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==', 'base64');
const url = `data:image/png;base64,${png.toString('base64')}`;
const cleanups: Array<() => void|Promise<void>> = [];
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0)) await cleanup(); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'butler-native-session-image-'));
  const path = join(root, 'thread_history_1.sqlite');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE thread_items(thread_id TEXT, turn_id TEXT, item_id TEXT, item_type TEXT, item_json TEXT, PRIMARY KEY(thread_id,turn_id,item_id))');
  const write = (value: string = url, type = 'userMessage', id = 'message', partType = 'image') => db.prepare('INSERT OR REPLACE INTO thread_items VALUES(?,?,?,?,?)')
    .run('thread', 'turn', id, type, JSON.stringify({ type, id, content: [{ type: 'text', text: '原消息' }, { type: partType, url: value }] }));
  write();
  const images=new SessionImages();
  cleanups.push(async () => { await images.close();db.close(); rmSync(root, { recursive: true, force: true }); });
  const source: SessionImageSource = { id: 'picture', name: '原生图片.png', path, encoding: 'codex-history-image', locator: { threadId: 'thread', turnId: 'turn', itemId: 'message', contentIndex: 1 } };
  const detail: SessionDetail = {
    session: { id: 'thread', provider: 'codex', title: 'Fixture', cwd: '/fixture', model: null, updatedAt: '', archived: false,
      state: 'completed', stateSource: 'persisted', capabilities: { read: true, send: false, interrupt: false, reason: 'fixture' } },
    items: [{ id: 'message', turnId: 'turn', kind: 'userMessage', role: 'user', text: '原消息', timestamp: null, imageSources: [source] }],
    totalItems: 1, coverage: 'complete', coverageNote: 'fixture', observedAt: '',
    usage: { contextWindow: null, contextUsed: null, lastInputTokens: null, lastOutputTokens: null, cumulativeTokens: null, observedAt: null, source: 'fixture', note: 'fixture' },
  };
  return { root, path, db, write, source, detail, images };
}
function token(value: string | undefined) { expect(value).toMatch(/^\/api\/session-images\/[A-Za-z0-9_-]{43}$/); return value!.split('/').at(-1)!; }

it('serves an assistant Markdown screenshot through a session URL while preserving its original destination', async () => {
  const { root, images, detail } = fixture();
  const path = join(root, '修改前 1.png');
  writeFileSync(path, png);
  const sourceUrl = path.replaceAll('\\', '/');
  const text = '![修改前](<' + sourceUrl + '>)';
  const item = { ...detail.items[0], kind: 'agentMessage', role: 'assistant' as const, text };
  item.imageSources = assistantImageSources(text, item);
  const [projected] = (await images.project({ ...detail, items: [item] }, 'codex')).items;
  expect(projected.text).toBe(text);
  expect(projected).not.toHaveProperty('imageSources');
  expect(projected.images).toMatchObject([{ sourceUrl }]);
  expect((await images.read(token(projected.images![0].url), 'thread'))?.bytes).toEqual(png);
});

it('returns a ready image for applications without the Codex body notification channel',async()=>{
 const f=fixture(),path=join(f.root,'local.png');writeFileSync(path,png);
 const detail={...f.detail,session:{...f.detail.session,provider:'zcode' as const},items:[{...f.detail.items[0],imageSources:[{id:'local',name:'local.png',path}]}]};
 const image=(await f.images.project(detail,'zcode',true)).items[0].images![0];
 expect(image.pending).not.toBe(true);expect((await f.images.read(token(image.url)))?.bytes).toEqual(png);
});

it('projects only explicit, authorized desktop image destinations and rechecks the original binding',async()=>{
  const f=fixture(),cwd=join(realpathSync(f.root),'project'),desktopId='f9510d58-451d-43cb-83a2-fd940198b067';
  mkdirSync(cwd);
  const jpg=await sharp({create:{width:20,height:20,channels:3,background:'red'}}).jpeg().toBuffer(),path=join(cwd,'照片 1.jpg');
  writeFileSync(path,jpg);
  const outside=join(realpathSync(f.root),'private.jpg');
  writeFileSync(outside,jpg);
  linkSync(outside,join(cwd,'hard.jpg'));
  if(process.platform!=='win32'){
    symlinkSync(outside,join(cwd,'linked.jpg'));
    symlinkSync(realpathSync(f.root),join(cwd,'folder'));
  }
  writeFileSync(join(cwd,'output.png'),png);
  writeFileSync(join(cwd,'private.jpg'),jpg);
  writeFileSync(join(cwd,'.hidden.jpg'),jpg);
  const text=`[照片](${pathToFileURL(path).href}) ![结果](./output.png)
[link](linked.jpg) [dir](folder/private.jpg) [hard](hard.jpg) [private](../private.jpg)
[host](https://example.org/x.jpg) [api](/api/settings.jpg) [unsafe](file://remote/x.jpg)
\`[code](./private.jpg)\` [hidden](.hidden.jpg) ./private.jpg`;
  let granted=true;
  const images=new SessionImages({managedScope:()=>granted?{desktopId,cwd}:undefined});
  cleanups.unshift(()=>images.close());
  const detail={...f.detail,session:{...f.detail.session,cwd,provider:'antigravity' as const},items:[
    {role:'user' as const,id:desktopId+':0',kind:'text',timestamp:null,text},
    {role:'assistant' as const,id:desktopId+':1',kind:'text',timestamp:null,text}
  ]};
  const projected=await images.projectManaged(detail);
  expect(projected.items[0].images).toBeUndefined();
  expect(projected.items[1].images?.map(i=>i.name)).toEqual(['照片 1.jpg','output.png']);
  const [album,output]=projected.items[1].images!.map(i=>token(i.url));
  expect(await images.read(album,'other')).toBeUndefined();
  expect((await images.read(album,'thread'))?.bytes).toEqual(jpg);
  expect(images.location('thread',album,'antigravity')).toBe(path);
  expect(images.location('thread',album,'codex')).toBeUndefined();
  expect((await images.read(output))?.bytes).toEqual(png);
  writeFileSync(join(cwd,'output.png'),jpg);
  expect(await images.read(output)).toBeUndefined();
  expect((await images.projectManaged({...detail,session:{...detail.session,archived:true}})).items[1].images).toBeUndefined();
  granted=false;
  expect(await images.read(album)).toBeUndefined();
  expect(images.location('thread',album,'antigravity')).toBeUndefined();
});

it('keeps saved-history pagination valid when its images were initially uncached',async()=>{
 const f=fixture(),store=new WorkspaceStore(join(f.root,'workspace.sqlite'));cleanups.push(()=>store.close());
 store.capture({...f.detail,items:[{id:'older',role:'assistant',kind:'agentMessage',text:'older',timestamp:null},...f.detail.items],totalItems:2});
 const service=new AppWorkspaceService({store,read:async()=>{throw Error('offline');},present:(detail,defer,signal)=>f.images.project(detail,'codex',defer,signal)});
 const own=store.settings(f.detail.session.id).sessionId,live=await service.read(own,1);
 expect(live.historyPage?.before).toBeTruthy();expect((await service.history(own,live.historyPage!.before!,1)).items[0].text).toBe('older');
});

it('preserves valid image tokens when the decoder is temporarily saturated',async()=>{
 const f=fixture(),images=[];
 for(let i=0;i<40;i++){
  const detail=structuredClone(f.detail);detail.items[0].imageSources![0].id=`image-${i}`;
  images.push(token((await f.images.project(detail,'codex')).items[0].images![0].url));
 }
 const results=await Promise.allSettled(images.map(id=>f.images.read(id)));
 for(let i=0;i<results.length;i++){
  expect(f.images.owner(images[i])).toBe('thread');
  const result=results[i];
  if(result.status==='rejected'){expect(result.reason.status).toBe(503);expect((await f.images.read(images[i]))?.bytes).toEqual(png);}
  else expect(result.value?.bytes).toEqual(png);
 }
});

it('waits for registration capacity for full history instead of returning an unscheduled placeholder',async()=>{
 const f=fixture();let release!:(value:any)=>void;
 const held=new Promise<any>(resolve=>{release=resolve;});
 const registrations=(f.images as any).registering as Map<string,Promise<any>>;
 for(let i=0;i<32;i++)registrations.set(`held-${i}`,held);
 const result=f.images.project(f.detail,'codex');
 await new Promise(r=>setTimeout(r,20));registrations.clear();release({});
 const image=(await result).items[0].images![0];expect(image.pending).not.toBe(true);expect(image.url).toBeTruthy();
});

it('keeps a second text session and timers responsive while many large native images are decoded',async()=>{
 const f=fixture();f.write(`data:image/png;base64,${Buffer.concat([png,Buffer.alloc(8*1024*1024)]).toString('base64')}`);
 f.detail.items[0].imageSources=Array.from({length:8},(_,i)=>({...f.source,id:`large-${i}`}));
 let ticks=0;const timer=setInterval(()=>ticks++,5);
 try{
  const pending=f.images.project(f.detail,'codex',true);
  const plain={...f.detail,session:{...f.detail.session,id:'another'},items:[{...f.detail.items[0],imageSources:undefined,text:'另一会话的正文'}]};
  const other=await Promise.race([f.images.project(plain,'codex',true),new Promise<never>((_,reject)=>setTimeout(()=>reject(Error('text blocked')),500).unref())]);
  expect(other.items[0].text).toBe('另一会话的正文');expect((await pending).items[0].images!.every(i=>i.pending)).toBe(true);
  await new Promise(r=>setTimeout(r,80));expect(ticks).toBeGreaterThan(2);
 }finally{clearInterval(timer);}
});

it('returns text while native images are being prepared and makes the completed image readable',async()=>{
 const f=fixture();let changed=0;
 const images=new SessionImages({onChange:()=>changed++});
 const projected=await images.project(f.detail,'codex',true);
 expect(projected.items[0].text).toBe('原消息');
 expect(projected.items[0].images![0]).toMatchObject({pending:true});
 expect(JSON.stringify(projected)).not.toContain(f.path);
 await vi.waitFor(()=>expect(changed).toBeGreaterThan(0));
 const ready=await images.project(f.detail,'codex',true);
 expect((await images.read(token(ready.items[0].images![0].url)))?.bytes).toEqual(png);
 await images.close();
});

it('projects native database images to opaque URLs and serves original bytes without copies or private locators', async () => {
  const f = fixture();
  const before = structuredClone(f.detail);
  const files = readdirSync(f.root);
  const projected = await f.images.project(f.detail, 'codex');
  const descriptor = projected.items[0].images![0];
  expect(descriptor).toMatchObject({ id: 'picture', name: '原生图片.png' });
  expect(f.images.location(f.detail.session.id,token(descriptor.url))).toBeNull();
  expect(f.images.location("another-session",token(descriptor.url))).toBeUndefined();
  const image = await f.images.read(token(descriptor.url));
  expect(image?.mime).toBe('image/png');
  expect(image?.bytes).toEqual(png);
  expect(image?.sourcePath).toBeUndefined();
  const serialized = JSON.stringify(projected);
  for (const privateValue of [f.path, 'locator', 'imageSources', 'data:image', 'contentIndex']) expect(serialized).not.toContain(privateValue);
  expect(f.detail).toEqual(before);
  expect(readdirSync(f.root)).toEqual(files);
});

it('serves only a completed native generated-image result slot and does not reveal its prompt or database path',async()=>{
  const f=fixture();
  f.db.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?)').run('thread','turn','generated','imageGeneration',JSON.stringify({type:'imageGeneration',status:'completed',result:png.toString('base64'),revisedPrompt:'PRIVATE_GENERATION_PROMPT'}));
  const detail=structuredClone(f.detail);
  detail.items=[{id:'generated',turnId:'turn',role:'tool',kind:'imageGeneration',text:'图片生成',timestamp:null,imageSources:[{...f.source,locator:{threadId:'thread',turnId:'turn',itemId:'generated',contentIndex:0,kind:'generated'} as any}]}];
  const projected=await f.images.project(detail,'codex'),descriptor=projected.items[0].images![0];
  expect(descriptor.unavailable).not.toBe(true);
  const bytes=await f.images.read(token(descriptor.url));expect(bytes?.bytes).toEqual(png);expect(bytes?.sourcePath).toBeUndefined();
  for(const secret of ['PRIVATE_GENERATION_PROMPT',f.path,'locator','imageSources','iVBORw0KGgo'])expect(JSON.stringify(projected)).not.toContain(secret);
  f.db.prepare("UPDATE thread_items SET item_json=json_set(item_json,'$.status','failed') WHERE item_id='generated'").run();
  expect(await f.images.read(token(descriptor.url))).toBeUndefined();
  expect((await f.images.project(detail,'codex')).items[0].images![0].unavailable).toBe(true);
  const forged=structuredClone(f.detail);forged.items[0].imageSources![0].locator={threadId:'thread',turnId:'turn',itemId:'generated',contentIndex:0,kind:'generated'} as any;
  expect((await f.images.project(forged,'codex')).items[0].images![0].unavailable).toBe(true);
});

it('keeps an actual source file available for Magic Space source updates', async () => {
  const f=fixture(),path=join(f.root,'output.png');writeFileSync(path,png);
  const detail=structuredClone(f.detail);detail.items[0].imageSources=[{id:'output',name:'output.png',path}];
  const projected=await f.images.project(detail,'codex');
  const image=await f.images.read(token(projected.items[0].images![0].url));
  expect(image?.sourcePath).toBe(realpathSync(path));
  expect(f.images.location(f.detail.session.id,token(projected.items[0].images![0].url))).toBe(realpathSync(path));
  expect(JSON.stringify(projected)).not.toContain(path);
});

it('keeps tokens stable across unrelated database updates and invalidates only a changed source image', async () => {
  const f = fixture();
  const first = (await f.images.project(f.detail, 'codex')).items[0].images![0].url;
  f.write(url, 'userMessage', 'other');
  expect((await f.images.project(f.detail, 'codex')).items[0].images![0].url).toBe(first);
  expect((await f.images.read(token(first)))?.bytes).toEqual(png);
  f.db.prepare('UPDATE thread_items SET item_json=json_set(item_json,\'$.content[0].text\',?) WHERE item_id=?').run('文字已编辑', 'message');
  expect((await f.images.project(f.detail, 'codex')).items[0].images![0].url).toBe(first);
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  f.write(`data:image/gif;base64,${gif.toString('base64')}`);
  expect(await f.images.read(token(first))).toBeUndefined();
  const updated = (await f.images.project(f.detail, 'codex')).items[0].images![0].url;
  expect(updated).not.toBe(first);
  expect((await f.images.read(token(updated)))?.bytes).toEqual(gif);
});

it('reuses validated native descriptors across unchanged polls without re-reading image payloads', async () => {
  const f = fixture();
  const first = (await f.images.project(f.detail, 'codex')).items[0].images![0];
  f.db.exec('BEGIN EXCLUSIVE');
  try{for (let poll = 0; poll < 4; poll++) expect((await f.images.project(f.detail, 'codex')).items[0].images![0]).toEqual(first);}
  finally{f.db.exec('ROLLBACK');}
  expect((await f.images.read(token(first.url)))?.bytes).toEqual(png);
});

it('uses native item revisions to avoid unrelated-write decoding and revalidates changed revisions', async () => {
  const f = fixture();
  f.detail.items[0].revision = 1;
  const first = (await f.images.project(f.detail, 'codex')).items[0].images![0].url;
  f.write(url, 'userMessage', 'other');
  expect((await f.images.project(f.detail, 'codex')).items[0].images![0].url).toBe(first);
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  f.write(`data:image/gif;base64,${gif.toString('base64')}`);
  f.detail.items[0].revision = 2;
  const next = (await f.images.project(f.detail, 'codex')).items[0].images![0].url;
  expect(next).not.toBe(first);
  expect(await f.images.read(token(first))).toBeUndefined();
  expect((await f.images.read(token(next)))?.bytes).toEqual(gif);
});

it('invalidates a cached descriptor when an actual image read no longer matches its fingerprint', async () => {
  const f = fixture(); f.detail.items[0].revision = 1;
  const first = (await f.images.project(f.detail, 'codex')).items[0].images![0].url;
  f.write('data:image/png;base64,broken!');
  expect(await f.images.read(token(first))).toBeUndefined();
  expect((await f.images.project(f.detail, 'codex')).items[0].images![0]).toMatchObject({ unavailable: true });
});

it('invalidates legacy descriptors when image changes are committed only to the database WAL', async () => {
  const f = fixture(); f.db.exec('PRAGMA journal_mode=WAL');
  const first = (await f.images.project(f.detail, 'codex')).items[0].images![0].url;
  expect((await f.images.project(f.detail, 'codex')).items[0].images![0].url).toBe(first);
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  f.write(`data:image/gif;base64,${gif.toString('base64')}`);
  const next = (await f.images.project(f.detail, 'codex')).items[0].images![0].url;
  expect(next).not.toBe(first);
  expect((await f.images.read(token(next)))?.bytes).toEqual(gif);
});

it('revalidates a replaced native database even when the item revision is unchanged', async () => {
  const f = fixture(); f.detail.items[0].revision = 1;
  const first = (await f.images.project(f.detail, 'codex')).items[0].images![0].url;
  renameSync(f.path, join(f.root, 'old.sqlite'));
  const replacement = new DatabaseSync(f.path);
  try {
    replacement.exec('CREATE TABLE thread_items(thread_id TEXT, turn_id TEXT, item_id TEXT, item_type TEXT, item_json TEXT)');
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    replacement.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?)').run('thread', 'turn', 'message', 'userMessage',
      JSON.stringify({ type: 'userMessage', content: [{ type: 'text', text: '' }, { type: 'image', url: `data:image/gif;base64,${gif.toString('base64')}` }] }));
    const next = (await f.images.project(f.detail, 'codex')).items[0].images![0].url;
    expect(next).not.toBe(first);
    expect(await f.images.read(token(first))).toBeUndefined();
    expect((await f.images.read(token(next)))?.bytes).toEqual(gif);
  } finally { replacement.close(); }
});

it('binds a native source to its application, thread, turn, item and bounded content index', async () => {
  const f = fixture();
  for (const change of [{ threadId: 'other' }, { turnId: 'other' }, { itemId: 'other' }, { contentIndex: -1 }, { contentIndex: 1.5 }, { contentIndex: 4096 }, { contentIndex: 0 }]) {
    const detail = structuredClone(f.detail);
    Object.assign(detail.items[0].imageSources![0].locator!, change);
    const projected = await f.images.project(detail, 'codex');
    expect(projected.items[0].images![0]).toMatchObject({ unavailable: true });
    expect(projected.items[0].images![0].url).toBeUndefined();
  }
  expect((await f.images.project(f.detail, 'zcode')).items[0].images![0]).toMatchObject({ unavailable: true });
});

it('refuses external URLs, malformed images, wrong MIME and non-user image records', async () => {
  const f = fixture();
  for (const value of ['https://example.invalid/private.png', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,broken!', `data:image/jpeg;base64,${png.toString('base64')}`, `data:image/png;base64,${Buffer.from('private plain text').toString('base64')}`]) {
    f.write(value);
    expect((await f.images.project(f.detail, 'codex')).items[0].images![0]).toMatchObject({ unavailable: true });
  }
  for (const [type, partType] of [['agentMessage', 'image'], ['userMessage', 'text']]) {
    f.write(url, type, 'message', partType);
    expect((await f.images.project(f.detail, 'codex')).items[0].images![0]).toMatchObject({ unavailable: true });
  }
  f.db.prepare('UPDATE thread_items SET item_json=?').run('{broken');
  expect((await f.images.project(f.detail, 'codex')).items[0].images![0]).toMatchObject({ unavailable: true });
});

it('refuses oversized data before exposing a native image descriptor', async () => {
  const f = fixture();
  f.write(`data:image/png;base64,${'A'.repeat(Math.ceil(20 * 1024 * 1024 / 3) * 4 + 64)}`);
  expect((await f.images.project(f.detail, 'codex')).items[0].images![0]).toMatchObject({ unavailable: true });
});

it('does not create missing databases or follow a database symlink', async () => {
  const f = fixture();
  const link = join(f.root, 'linked.sqlite');
  symlinkSync(f.path, link);
  const files = readdirSync(f.root);
  for (const path of [join(f.root, 'missing.sqlite'), link]) {
    const detail = structuredClone(f.detail);
    detail.items[0].imageSources![0].path = path;
    expect((await f.images.project(detail, 'codex')).items[0].images![0]).toMatchObject({ unavailable: true });
  }
  expect(readdirSync(f.root)).toEqual(files);
});

it('expires native media tokens and rejects unregistered tokens', async () => {
  const f = fixture();
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-10T12:00:00Z'));
  const image = (await f.images.project(f.detail, 'codex')).items[0].images![0];
  const id = token(image.url);
  vi.setSystemTime(new Date('2026-10-10T12:31:00Z'));
  expect(await f.images.read(id)).toBeUndefined();
  expect(await f.images.read('a'.repeat(43))).toBeUndefined();
});

it('serves an adapter-attested inherited image only within its verified fork and strips the attestation',async()=>{
 const f=fixture();f.detail.session.id='fork';f.source.inheritedForThreadId='fork';
 const projected=await f.images.project(f.detail,'codex');expect((await f.images.read(token(projected.items[0].images![0].url)))?.bytes).toEqual(png);
 expect(JSON.stringify(projected)).not.toContain('inheritedForThreadId');
 f.detail.session.id='other-fork';expect((await f.images.project(f.detail,'codex')).items[0].images![0].unavailable).toBe(true);
});
