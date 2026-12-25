import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {mkdir, mkdtemp, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {createSpotlightSearch} from '../src/server/file-search-spotlight.js';

const commands = vi.hoisted(() => [] as string[]);
vi.mock('node:child_process', async load => {
  const api = await load<typeof import('node:child_process')>();
  const {promisify} = await import('node:util');
  function observe<T extends Function>(fn: T): T {
    function check(args: unknown[]) {
      const cmd = String(args[0]);
      commands.push(cmd);
      if (/(?:^|[/\\])(?:mdfind|mdls|mdimport|osascript|stat|xattr)$/u.test(cmd)) throw new Error('Unexpected external search program');
    }
    function wrapped(this: unknown, ...args: unknown[]) {check(args); return Reflect.apply(fn, this, args);}
    const custom: unknown = Reflect.get(fn,promisify.custom);
    if (typeof custom === 'function') Object.defineProperty(wrapped,promisify.custom,{
      value: (...args: unknown[]) => {check(args); return Reflect.apply(custom,fn,args);},
    });
    return wrapped as unknown as T;
  }
  return {...api,execFile:observe(api.execFile),spawn:observe(api.spawn),execFileSync:observe(api.execFileSync),spawnSync:observe(api.spawnSync)};
});

describe('Mac Butler built-in search provider', () => {
  let temp: string;
  const providers: ReturnType<typeof createSpotlightSearch>[] = [];
  function create(options: Parameters<typeof createSpotlightSearch>[0]) {
    const provider = createSpotlightSearch(options);
    providers.push(provider);
    return provider;
  }
  beforeEach(async () => {commands.length = 0; temp = await realpath(await mkdtemp(join(tmpdir(),'butler-built-in-')));});
  afterEach(async () => {
    for (const provider of providers.splice(0)) provider.close?.();
    await rm(temp,{recursive:true,force:true});
  });

  it('preserves the platform gate and explicitly injected provider contract', async () => {
    const run = vi.fn(async () => '');
    const injected = create({platform:'aix',roots:[temp],run});
    expect(injected.available).toBe(false);
    expect(injected.backend).toBeUndefined();
    expect(await injected.searchWithStatus(['Synthetic'])).toMatchObject({state:'unavailable',hits:[]});
    expect(run).not.toHaveBeenCalled();
  });

  it('resolves an unopened title-only signature in a second root and rechecks opaque IDs', async () => {
    const folders = [join(temp,'first'),join(temp,'second')];
    await Promise.all(folders.map(path => mkdir(path)));
    const person = '沈澜', alias = join(folders[1],'沈老师.jpg'), fake = join(folders[0],'沈澜.jpg');
    await writeFile(fake,'%PDF-1.4\nSynthetic extension mismatch.');
    const svg = '<svg width="360" height="160" xmlns="http://www.w3.org/2000/svg"><rect width="360" height="160" fill="white"/>' +
      '<path d="M38 107 Q72 11 77 51 T108 91 Q117 41 107 39 Q92 49 109 87 T149 66 M135 112 Q171 43 180 67 T218 80 ' +
      'Q228 60 210 56 Q194 66 203 92 Q223 107 255 77 T298 80 M101 123 Q182 115 266 103" fill="none" stroke="#141720" stroke-width="4"/></svg>';
    await writeFile(alias,await sharp(Buffer.from(svg)).jpeg({quality:92}).toBuffer());
    const provider = create({roots:folders});
    expect(provider.backend).toBe('butler-index');
    const live: string[] = [];
    const result = await provider.searchWithStatus([person], undefined, {imageSearch:{person,phase:'person'},
      onHits: hits => {const shape = hits.find(hit => hit.path === alias)?.signature_image?.appearance; if (shape) live.push(shape);}});
    expect(result.hits.map(hit => hit.path)).toEqual([alias]);
    expect(result.hits[0].signature_image).toEqual({alias:true,appearance:'ink_like'});
    expect(live).toContain('ink_like');
    expect(result.imageDiagnostics?.aliasSearch?.verified).toBe(1);
    expect(await provider.detail(result.hits[0].id)).toMatchObject({name:'沈老师.jpg',path:alias});
    await rename(alias,alias + '.previous'); await writeFile(alias,'New file');
    await expect(provider.detail(result.hits[0].id)).rejects.toThrow();
    expect(commands).not.toContain('/usr/bin/stat');
    expect(commands).not.toContain('/usr/bin/mdfind');
    expect(commands).not.toContain('/usr/bin/mdls');
  });

  it('distinguishes a fully enumerated empty root from an incomplete count', async () => {
    const intent = {imageSearch:{person:'Jane Doe',phase:'person' as const}};
    const empty = await create({roots:[temp]}).searchWithStatus(['Jane Doe'],undefined,intent);
    expect(empty).toMatchObject({state:'complete',hits:[],imageDiagnostics:{scopedIndexedImages:0,scopedOtherNameHits:0}});
    for (let i = 0; i < 8; i++) await writeFile(join(temp,'record-'+i+'.txt'),'A synthetic note.');
    const limited = create({roots:[temp],indexOptions:{maxEntries:2}});
    const partial = await limited.searchWithStatus(['Jane Doe'],undefined,intent);
    expect(partial).toMatchObject({state:'partial',hits:[]});
    expect(partial.diagnostics?.builtinIncomplete?.length).toBeGreaterThan(0);
    expect(partial.imageDiagnostics?.perTerm).toEqual([{term:'Jane Doe'}]);
    expect(partial.imageDiagnostics?.scopedIndexedImages).toBeUndefined();
    expect(partial.imageDiagnostics?.errors).toBe(0);
  });

  it('searches body text and verifies its phrase through the normal file reference', async () => {
    const path = join(temp,'minutes.txt');
    await writeFile(path,'Project minutes. The bluebell variant is under review.');
    const provider = create({roots:[temp]});
    const result = await provider.searchWithStatus(['bluebell variant']);
    const hit = result.hits.find(file => file.path === path);
    expect(hit, result.reason).toBeDefined();
    const verified = await provider.verify(hit!.id,'bluebell variant',hit!.mtime);
    expect(verified.status).toBe('matched');
    expect(commands.some(cmd => /(?:^|\/)(?:mdfind|mdls)$/u.test(cmd))).toBe(false);
  });
});
