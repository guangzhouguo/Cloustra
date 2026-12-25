import { expect, it } from 'vitest';
import { SessionSync } from '../src/server/session-sync';
import type { SessionDetail, SessionItem } from '../src/shared/types';

const item = (id: string, turnId = 'turn', text = id): SessionItem => ({ id, turnId, text, role: 'assistant', kind: 'agentMessage', timestamp: null });
const detail = (items: SessionItem[], id = 'session'): SessionDetail => ({
  session: { id, provider: 'codex', title: 'Example', cwd: '', model: null, updatedAt: '', archived: false,
    state: 'unknown', stateSource: 'persisted', capabilities: { read: true, send: false, interrupt: false } },
  items, totalItems: items.length, coverage: 'complete', coverageNote: '', observedAt: '2026-10-11T00:00:00Z',
  usage: { contextWindow: null, contextUsed: null, lastInputTokens: null, lastOutputTokens: null, cumulativeTokens: null, observedAt: null, source: '', note: '' },
});

it('applies streaming edits, additions, removals and reordering using native turn + item identity', async () => {
  let source = detail([item('same', 'a'), item('same', 'b'), item('removed')]);
  const sync = new SessionSync({ read: async () => source });
  const first = await sync.read('session', 100);
  source = detail([item('same', 'b', 'continued'), item('new'), item('same', 'a')]);
  const update = await sync.read('session', 100, first.cursor);
  expect(update).toMatchObject({ type: 'delta', baseCursor: first.cursor, order: ['b:same', 'turn:new', 'a:same'],
    removed: ['turn:removed'], upserts: [{ id: 'same', turnId: 'b', text: 'continued' }, { id: 'new' }] });
});

it('sends metadata-only changes but keeps an observation-only check tiny', async () => {
  const source = detail([item('a')]);
  const sync = new SessionSync({ read: async () => source });
  const first = await sync.read('session', 100);
  source.observedAt = '2026-10-11T00:00:01Z';
  expect(await sync.read('session', 100, first.cursor)).toEqual({ type: 'unchanged', cursor: first.cursor, observedAt: source.observedAt });
  source.session.capabilities.send = true;
  source.latestTurn = { id: 'running', status: 'inProgress' };
  source.usage.observedAt = '2026-10-11T00:00:01Z';
  expect(await sync.read('session', 100, first.cursor)).toMatchObject({ type: 'delta', upserts: [], removed: [],
    meta: { session: { capabilities: { send: true } }, latestTurn: source.latestTurn, usage: { observedAt: source.usage.observedAt } } });
});

it('resets unknown, expired, cross-session and different-limit cursors to snapshots', async () => {
  let now = 100;
  const sync = new SessionSync({ read: async id => detail([item('a')], id), ttlMs: 100, now: () => now });
  const first = await sync.read('session', 100);
  expect((await sync.read('session', 100, 'missing')).type).toBe('snapshot');
  expect((await sync.read('other', 100, first.cursor)).type).toBe('snapshot');
  expect((await sync.read('session', 50, first.cursor)).type).toBe('snapshot');
  now = 201;
  const expired = await sync.read('session', 100, first.cursor);
  expect(expired.type).toBe('snapshot');
  expect(expired.cursor).not.toBe(first.cursor);
});

it('bounds both baseline count and total retained bytes', async () => {
  const sync = new SessionSync({ read: async id => detail([item('a')], id), maxEntries: 1 });
  const first = await sync.read('session', 100);
  await sync.read('other', 100);
  expect((await sync.read('session', 100, first.cursor)).type).toBe('snapshot');
  const tiny = new SessionSync({ read: async () => detail([item('a')]), maxBytes: 1 });
  const oversized = await tiny.read('session', 100);
  expect((await tiny.read('session', 100, oversized.cursor)).type).toBe('snapshot');
});

it('coalesces overlapping reads and preserves a valid cursor after a failed source read', async () => {
  let release: ((value: SessionDetail) => void) | undefined;
  let reads = 0;
  const sync = new SessionSync({ read: async () => {
    reads++;
    if (reads === 2) throw Error('temporarily unavailable');
    if (reads > 2) return detail([item('a'), item('b')]);
    return new Promise<SessionDetail>(done => { release = done; });
  } });
  const first = sync.read('session', 100), second = sync.read('session', 100);
  await Promise.resolve();
  release!(detail([item('a')]));
  const [a, b] = await Promise.all([first, second]);
  expect(a).toEqual(b);
  expect(reads).toBe(1);
  await expect(sync.read('session', 100, a.cursor)).rejects.toThrow('temporarily unavailable');
  expect(await sync.read('session', 100, a.cursor)).toMatchObject({ type: 'delta', baseCursor: a.cursor, upserts: [{ id: 'b' }] });
});

it('falls back safely when native identities are ambiguous and isolates baselines from caller mutation', async () => {
  let source = detail([item('a')]);
  const sync = new SessionSync({ read: async () => source });
  const first = await sync.read('session', 100);
  if (first.type !== 'snapshot') throw Error('snapshot');
  first.detail.items[0].text = 'caller mutation';
  source.items[0].text = 'native continuation';
  expect(await sync.read('session', 100, first.cursor)).toMatchObject({ type: 'delta', upserts: [{ text: 'native continuation' }] });
  source = detail([item('a'), item('a')]);
  const ambiguous = await sync.read('session', 100, first.cursor);
  expect(ambiguous.type).toBe('snapshot');
  expect((await sync.read('session', 100, ambiguous.cursor)).type).toBe('snapshot');
});

it('preserves readable history when the adapter reports a temporarily unavailable database', async () => {
  let source = detail([item('a')]);
  const sync = new SessionSync({ read: async () => source });
  const first = await sync.read('session', 100);
  source = { ...detail([]), coverage: 'unknown', totalItems: null, coverageNote: 'History unavailable' };
  await expect(sync.read('session', 100, first.cursor)).rejects.toMatchObject({ status: 503 });
  source = detail([item('a'), item('b')]);
  expect(await sync.read('session', 100, first.cursor)).toMatchObject({ type: 'delta', removed: [], upserts: [{ id: 'b' }] });
});

it('rejects unavailable history even after its valid baseline expired or was evicted', async () => {
  let now = 0, unavailable = false;
  const sync = new SessionSync({ ttlMs: 100, maxEntries: 1, now: () => now,
    read: async id => unavailable ? { ...detail([], id), coverage: 'unknown', totalItems: null } : detail([item('a')], id) });
  const first = await sync.read('session', 100);
  now = 101;
  unavailable = true;
  await expect(sync.read('session', 100, first.cursor)).rejects.toMatchObject({ status: 503 });
  await expect(sync.read('initially-unavailable', 100)).rejects.toMatchObject({ status: 503 });
  unavailable = false;
  const restored = await sync.read('session', 100);
  await sync.read('other', 100);
  unavailable = true;
  await expect(sync.read('session', 100, restored.cursor)).rejects.toMatchObject({ status: 503 });
});

it('resets a baseline that expires during a slow source read', async () => {
  let now = 0;
  const sync = new SessionSync({ now: () => now, ttlMs: 100, read: async () => { now += 60; return detail([item(String(now))]); } });
  const first = await sync.read('session', 100);
  now = 120;
  expect((await sync.read('session', 100, first.cursor)).type).toBe('snapshot');
});

it('never joins an older read after the last body event, but preserves the previous cursor',async()=>{
 let version=0,reads=0,finish!:(value:SessionDetail)=>void;
 const sync=new SessionSync({revision:()=>version,read:async()=>{
   reads++;return reads===2?new Promise<SessionDetail>(resolve=>{finish=resolve;}):detail([item(String(version))]);
 }});
 const first=await sync.read('session',100);
 const before=sync.read('session',100,first.cursor);await Promise.resolve();
 version++;
 const after=sync.read('session',100,first.cursor);await Promise.resolve();
 finish(detail([item('0')]));
 expect((await before).type).toBe('unchanged');
 expect(await after).toMatchObject({type:'delta',baseCursor:first.cursor,upserts:[{id:'1'}]});
});

it('sends only appended text to capable subscribers and replaces edits and attachments intact',async()=>{
  const {applySessionSync}=await import('../src/client/session-sync');
  const prefix='长回复🙂'.repeat(1000);
  const source=detail([item('answer','turn',prefix),item('other')]);
  const sync=new SessionSync({read:async()=>source});
  const initial=await sync.read('session',100);
  const base=applySessionSync(null,initial,'session');
  source.items[0].text+='完成✅';
  const delta=await sync.read('session',100,initial.cursor,true);
  expect(JSON.stringify(delta)).not.toContain(prefix.slice(0,80));
  expect(delta).toMatchObject({type:'delta',upserts:[],appends:[{key:'turn:answer',from:prefix.length,text:'完成✅'}]});
  const next=applySessionSync(base,delta,'session');
  expect(next.detail).toEqual(source);
  expect(next.detail.items[1]).toBe(base.detail.items[1]);
  expect((await sync.read('session',100,initial.cursor))).toMatchObject({upserts:[source.items[0]]});
  expect(()=>applySessionSync(base,{...delta,appends:[{key:'turn:answer',from:3,text:'x'}]} as typeof delta,'session')).toThrow();
  source.items[0].text+=' image';
  source.items[0].images=[{id:'photo',name:'photo.jpg',url:'/api/session-images/photo'}];
  const withImage=await sync.read('session',100,next.cursor,true);
  expect(withImage).toMatchObject({upserts:[source.items[0]]});
  const updated=applySessionSync(next,withImage,'session');
  source.items[0].text='rewritten';
  const edit=await sync.read('session',100,updated.cursor,true);
  expect(applySessionSync(updated,edit,'session').detail).toEqual(source);
});

it('keeps the latest baseline of a quiet session while a different reply is streaming',async()=>{
  let n=0;
  const sync=new SessionSync({maxEntries:3,read:async id=>detail([item('x','t',id==='quiet'?'静'.repeat(80):'流'.repeat(80+n))],id)});
  const quiet=await sync.read('quiet',100);
  for(n=0;n<6;n++)await sync.read('busy',100);
  expect((await sync.read('quiet',100,quiet.cursor,true)).type).toBe('unchanged');
});

it('streams 256 open sessions in reverse order without flushing their current cursors',async()=>{
  let suffix='';
  const sync=new SessionSync({read:async id=>detail([item('x','t','长'.repeat(24000)+suffix)],id)});
  const cursors=new Map<string,string>();
  for(let i=0;i<256;i++)cursors.set(String(i),(await sync.read(String(i),100)).cursor);
  suffix='续';
  let appended=0;
  for(const [id,cursor] of [...cursors].reverse()){
    const result=await sync.read(id,100,cursor,true);
    if(result.type==='delta'&&result.appends?.[0].text===suffix)appended++;
  }
  expect(appended).toBe(256);
});

it('accepts native streaming only for matching, unexpired live Codex cursors',async()=>{
 let now=0;
 const source=detail([item('one')]);
 const sync=new SessionSync({read:async()=>source,now:()=>now,ttlMs:1000});
 const first=await sync.read('session',100);
 expect(sync.hasLiveBaseline('other',100,first.cursor)).toBe(false);
 expect(sync.hasLiveBaseline('session',99,first.cursor)).toBe(false);
 expect(sync.hasLiveBaseline('session',100,first.cursor)).toBe(true);
 now=1000;
 expect(sync.hasLiveBaseline('session',100,first.cursor)).toBe(false);
 source.workspace={sessionId:'a',projectId:'b',source:'saved'};
 const saved=await sync.read('session',100);
 expect(sync.hasLiveBaseline('session',100,saved.cursor)).toBe(false);
 source.workspace=undefined;source.session.archived=true;
 const archived=await sync.read('session',100);
 expect(sync.hasLiveBaseline('session',100,archived.cursor)).toBe(false);
});

it('reuses only a current native baseline and never blesses an invalidation that raced the read',async()=>{
 let revision=0,now=0,race=false,reads=0;
 const sync=new SessionSync({revision:()=>revision,ttlMs:5000,now:()=>now,read:async()=>{
  reads++;if(race)revision++;return detail([item('a')]);
 }});
 const first=await sync.read('session',20);
 const resume=()=>sync.resumeNative('session',20,first.cursor);
 expect(resume()).toMatchObject({type:'unchanged',cursor:first.cursor});
 expect(sync.resumeNative('other',20,first.cursor)).toBeUndefined();
 expect(sync.resumeNative('session',100,first.cursor)).toBeUndefined();
 expect(reads).toBe(1);
 revision++;expect(resume()).toBeUndefined();
 race=true;await sync.read('session',20,first.cursor);expect(resume()).toBeUndefined();
 race=false;await sync.read('session',20,first.cursor);expect(resume()?.cursor).toBe(first.cursor);
 now=5001;expect(resume()).toBeUndefined();
});
