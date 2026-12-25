import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, truncate, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {execFile, execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {basename, join} from 'node:path';
import {strToU8, zipSync} from 'fflate';
import sharp from 'sharp';
import {createSpotlightSearch, fileSearchQualifier} from '../src/server/file-search-spotlight.js';
import {rankFileSearchHits, summarizeFileEvidence} from '../src/server/file-search-ranking.js';
import {minimalPdf} from './helpers/minimal-pdf.js';

type Run = NonNullable<NonNullable<Parameters<typeof createSpotlightSearch>[0]>['run']>;
const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const plist = (title: string, authors: string[], types: string[]) =>
  '<plist><dict><key>kMDItemTitle</key><string>' + xml(title) + '</string>'
  + '<key>kMDItemAuthors</key><array>' + authors.map(s => '<string>' + xml(s) + '</string>').join('') + '</array>'
  + '<key>kMDItemContentTypeTree</key><array>' + types.map(s => '<string>' + s + '</string>').join('') + '</array></dict></plist>';

function syntheticInkJpeg() {
  const svg = '<svg width="360" height="160" xmlns="http://www.w3.org/2000/svg"><rect width="360" height="160" fill="white"/>' +
    '<path d="M38 107 Q72 11 77 51 T108 91 Q117 41 107 39 Q92 49 109 87 T149 66 M135 112 Q171 43 180 67 T218 80 ' +
    'Q228 60 210 56 Q194 66 203 92 Q223 107 255 77 T298 80 M101 123 Q182 115 266 103" fill="none" stroke="#141720" stroke-width="4"/></svg>';
  return sharp(Buffer.from(svg)).jpeg({quality:92}).toBuffer();
}

describe('scoped Spotlight file search', () => {
  it('requires a correction explicitly attached to a single prime with the requested base', () => {
    for(const term of ["β'修正", 'beta prime修正的海洋模型', 'beta-prime corrected spectra','corrections of order β′'])
      expect(fileSearchQualifier(term)).toBe('β′ 修正');
    for(const term of ['β displacement, corrections', 'β″ corrections', 'beta double prime corrections',
      'x_beta-prime corrections', 'β′ corrections and γ′ corrections', 'β′ value and separate optical correction'])
      expect(fileSearchQualifier(term)).toBeUndefined();
  });
  let temp: string, root: string;
  let names: string[], bodies: string[];
  let metadata: Map<string, string>, flags: Map<string, string>;
  let run: ReturnType<typeof vi.fn<Run>>;
  beforeEach(async () => {
    temp = await realpath(await mkdtemp(join(tmpdir(), 'butler-search-')));
    root = join(temp, 'scope');
    await mkdir(root);
    names = []; bodies = []; metadata = new Map(); flags = new Map();
    run = vi.fn<Run>(async (command, args, signal) => {
      signal.throwIfAborted();
      const last = args.at(-1)!;
      if (command === '/usr/bin/mdfind') {
        expect(args.slice(0, -1)).toEqual(['-0', '-onlyin', root, '-literal']);
        const paths = last.includes('kMDItemFSName') ? names : bodies;
        return paths.map(path => path + '\0').join('');
      }
      if (command === '/usr/bin/stat') return args.slice(2).map(p => flags.get(p) ?? '0').join('\n') + '\n';
      if (command === '/usr/bin/mdls') return metadata.get(last) ?? plist(basename(last), [], ['public.text']);
      return '';
    });
  });
  afterEach(async () => {await rm(temp, {recursive: true, force: true});});
  const provider = () => createSpotlightSearch({roots: [root], platform: 'darwin', run});
  async function file(name: string, body = '') {
    const path = join(root, name); await writeFile(path, body); return path;
  }

  it('restricts signature retrieval to real images named for the person or inside validated named folders', async () => {
    const folder = join(root, '沈岚'), neighbor = join(root, '沈岚舟'), hidden = join(root, '.沈岚');
    const pkg = join(root, '沈岚-2099'), link = join(root, '沈岚-other');
    for (const dir of [folder, neighbor, hidden, pkg]) {
      await mkdir(dir);
      metadata.set(dir, plist('', [], ['public.folder', ...(dir === pkg ? ['com.apple.package'] : [])]));
    }
    await symlink(neighbor, link);
    const owned = await file('沈岚签名.png'), signature = await file('沈岚/签名.png'), other = await file('沈岚/海边.png');
    const decoy = await file('沈岚舟签名.png'), pdf = await file('沈岚.pdf'), wrongType = await file('沈岚.png');
    const remote = await file('沈岚-icloud.png'), generic = await file('签名.png');
    for (const path of [owned, signature, other, decoy, remote, generic]) metadata.set(path, plist('', [], ['public.png','public.image']));
    for (const path of [pdf, wrongType]) metadata.set(path, plist('', [], ['com.adobe.pdf']));
    flags.set(remote, String(0x40000000));
    const searches: {dir: string; query: string}[] = [];
    const backend: Run = async (cmd, args, signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd, args, signal);
      const dir = args[2], query = args.at(-1)!;
      searches.push({dir, query});
      if (query.includes('"public.folder"')) return [folder, neighbor, pkg, link, hidden].join('\0') + '\0';
      const paths = dir === root ? [owned, decoy, pdf, wrongType, remote, generic] : [signature, other, generic];
      return paths.join('\0') + '\0';
    };
    const index = createSpotlightSearch({roots: [root], platform: 'darwin', run: backend});
    const result = await index.searchWithStatus(['签名','电子'], undefined, {imageSearch: {person: '沈岚', phase: 'person'}});
    expect(result.state).toBe('complete');
    expect(result.hits.map(hit => hit.path)).toEqual([owned, signature, other]);
    expect(result.hits.map(hit => hit.reasons)).toEqual([['文件名命中：沈岚'], ['所在目录命中：沈岚'], ['所在目录命中：沈岚']]);
    expect([...new Set(searches.map(s => s.dir))].sort()).toEqual([root,folder].sort());
    expect(searches.filter(s => s.dir === root && s.query.includes('沈岚'))).toHaveLength(2);
    expect(searches.filter(s => s.dir === root).some(s => s.query.includes('沈老师'))).toBe(true);
    for (const {dir, query} of searches) {
      expect(query).not.toMatch(/kMDItemTitle|kMDItemTextContent|kMDItemAuthors/);
      if (dir === root) {expect(query).toMatch(/沈岚|沈老师/); expect(query).not.toContain('签名');}
      if (!query.includes('"public.folder"')) expect(query).toContain('"public.image"');
    }
    expect(searches.filter(s => s.dir === folder).some(s => s.query.includes('签名'))).toBe(true);
    searches.length = 0;
    const wide = await index.searchWithStatus(['签名'], undefined, {imageSearch: {person: '沈岚', phase: 'widen'}});
    expect(wide.hits.find(hit => hit.path === generic)?.reasons).toEqual(['文件名命中：签名']);
    expect(wide.hits.map(hit => hit.path)).not.toContain(wrongType);
    for (const {dir, query} of searches) {expect(dir).toBe(root); expect(query).toContain('签名');}
  });

  it('reports the observed reason for each rejected path without counting its final recheck twice', async () => {
    const paths = await Promise.all(['hidden.png','remote.png','drawing.svg','metadata.png','unknown.png','ready.png']
      .map(name => file('signature-' + name)));
    for (const path of paths) metadata.set(path, plist('', [], ['public.image']));
    flags.set(paths[0], String(0x8000)); flags.set(paths[1], String(0x40000000));
    metadata.set(paths[3], plist('', [], []));
    const folder = join(root,'signature archive'); await mkdir(folder);
    metadata.set(folder,plist('',[],['public.folder','com.apple.package']));
    const backend: Run = async (cmd,args,signal) => {
      if (cmd === '/usr/bin/stat' && args.at(-1) === paths[4]) throw new Error('unclassified synthetic failure');
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      return (args.at(-1)!.includes('"public.folder"') ? [folder] : paths).join('\0') + '\0';
    };
    const result = await createSpotlightSearch({roots:[root],platform:'darwin',run:backend})
      .searchWithStatus(['signature'],undefined,{imageSearch:{person:'Lin Yuan',phase:'widen'}});
    expect(result.hits.map(hit => hit.path)).toEqual([paths[5]]);
    expect(result.imageDiagnostics).toMatchObject({rejectedAccess:6,accessRejections:{
      hiddenOrPackage:2,unsafeFile:1,notOpenable:1,metadataFailure:1,unknown:1}});
  });

  it('counts approved predicates separately, retaining unknown fields and already-published results on count timeout', async () => {
    const path = await file('generic-signature.png');
    metadata.set(path,plist('',[],['public.image']));
    let published = false, beforeCount = false;
    const backend: Run = async (cmd,args,signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      const query = args.at(-1)!, folder = query.includes('"public.folder"');
      if (args[0] !== '-count') return folder ? '' : path + '\0';
      beforeCount ||= published;
      if (query.includes('签名')) return folder ? '0\n' : '7\n';
      if (!folder) return '11\n';
      return new Promise((_,reject) => signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
    };
    const result = await createSpotlightSearch({roots:[root],platform:'darwin',run:backend,timeoutMs:900})
      .searchWithStatus(['签名','signature'],undefined,{imageSearch:{person:'Lin Yuan',phase:'widen'},
        onHits:hits => {published ||= !!hits.length;}});
    expect(beforeCount).toBe(true);
    expect(result).toMatchObject({state:'complete',imageDiagnostics:{timedOut:false,errors:0}});
    expect(result.hits.map(h => h.path)).toEqual([path]);
    expect(result.imageDiagnostics?.perTerm).toEqual([{term:'签名',filenameHits:7,folderHits:0},{term:'signature',filenameHits:11}]);
  });

  it('recovers legitimate directories when package signing resources fill an index page, preserving the original row counts', async () => {
    const system = Array.from({length:32},(_,i) => join(root,'Synthetic-'+i+'.app','Contents','_CodeSignature'));
    const folder = join(root,'Signature scans'); await mkdir(folder);
    metadata.set(folder,plist('',[],['public.folder']));
    const path = await file('Signature scans/hand.png'); metadata.set(path,plist('',[],['public.image']));
    const backend: Run = async (cmd,args,signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      const query = args.at(-1)!, folders = query.includes('"public.folder"');
      if (args[0] === '-count') return folders ? '33\n' : '0\n';
      if (folders) return (query.includes('!= "_CodeSignature"') ? [folder] : system).join('\0') + '\0';
      return args[2] === folder ? path + '\0' : '';
    };
    const result = await createSpotlightSearch({roots:[root],platform:'darwin',run:backend})
      .searchWithStatus(['signature'],undefined,{imageSearch:{person:'Lin Yuan',phase:'widen'}});
    expect(result.hits.map(h => h.path)).toEqual([path]);
    expect(result.imageDiagnostics).toMatchObject({capped:true,omittedSystemSignatureFolders:32,folderHits:33,
      foldersScanned:1,rejectedPath:32,perTerm:[{term:'signature',filenameHits:0,folderHits:33}]});
  });

  it('keeps a title-only image and its inspection slot even when full-name hits fill the verification shortlist', async () => {
    const person = '邵澄', second = join(temp,'second'); await mkdir(second);
    const exact = await Promise.all(Array.from({length:40},(_,i) => {
      const path = join(i < 30 ? root : second,person + '-' + i + '.jpg');
      metadata.set(path,plist('',[],['public.image']));
      return writeFile(path,'').then(() => path);
    }));
    const alias = join(second,'邵老师.jpg'); await writeFile(alias,await syntheticInkJpeg()); metadata.set(alias,plist('',[],['public.image']));
    const backend: Run = async (cmd,args,signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      if (args[0] === '-count') return '0\n';
      const query = args.at(-1)!;
      if (query.includes('"public.folder"')) return '';
      if (query.includes(person)) return exact.filter(path => path.startsWith(args[2] + '/')).map(path => path + '\0').join('');
      return args[2] === second ? alias + '\0' : '';
    };
    const batches: string[] = [];
    const found = await createSpotlightSearch({roots:[root,second],platform:'darwin',run:backend}).searchWithStatus([person], undefined, {
      imageSearch:{person,phase:'person'}, onHits:hits => {
        const state = hits.find(h => h.path === alias)?.signature_image?.appearance;
        if (state) batches.push(state);
      }});
    expect(found.hits).toHaveLength(37);
    expect(found.hits[0].signature_image?.alias).toBe(false);
    expect(found.hits.find(h => h.path === alias)?.signature_image).toEqual({alias:true,appearance:'ink_like'});
    expect(batches).toContain('unavailable'); expect(batches.at(-1)).toBe('ink_like');
    expect(found.imageDiagnostics).toMatchObject({capped:true,aliasSearch:{verified:1},appearance:{attempted:6,inkLike:1,notInspected:31}});
  });

  it('publishes the appearance of a shortlisted title image while a full-name directory query is still busy', async () => {
    const person = '杜澄', path = await file('杜老师.jpg'); await writeFile(path,await syntheticInkJpeg());
    metadata.set(path,plist('',[],['public.image']));
    let busy = false, sawInkBeforeRelease = false;
    const backend: Run = async (cmd,args,signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      if (args[0] === '-count') return '1\n';
      const query = args.at(-1)!;
      if (query.includes(person) && query.includes('"public.folder"')) {
        busy = true;
        return new Promise((_,reject) => signal.addEventListener('abort',() => {busy = false; reject(signal.reason);},{once:true}));
      }
      return query.includes('杜老师') && query.includes('"public.image"') ? path + '\0' : '';
    };
    const found = await createSpotlightSearch({roots:[root],platform:'darwin',run:backend,timeoutMs:1900}).searchWithStatus([person],undefined,{
      imageSearch:{person,phase:'person'},onHits:list => {if (busy && list.some(hit => hit.signature_image?.appearance === 'ink_like')) sawInkBeforeRelease = true;}});
    expect(sawInkBeforeRelease).toBe(true);
    expect(found).toMatchObject({state:'partial',imageDiagnostics:{timedOut:true,aliasSearch:{verified:1},appearance:{attempted:1,inkLike:1}}});
    expect(found.hits[0].signature_image).toEqual({alias:true,appearance:'ink_like'});
  });

  it('withdraws a replaced file before publishing its appearance and keeps an oversized title-only image unresolved', async () => {
    const person = '陶澄', changing = await file('陶老师.jpg'), oversized = await file('陶教授.jpg');
    const data = await syntheticInkJpeg();
    await Promise.all([writeFile(changing,data),writeFile(oversized,data)]);
    await truncate(oversized,8*1024*1024+1);
    for (const path of [changing,oversized]) metadata.set(path,plist('',[],['public.image']));
    let metadataReads = 0;
    const backend: Run = async (cmd,args,signal) => {
      if (cmd === '/usr/bin/mdls' && args.at(-1) === changing && ++metadataReads === 4) {
        await rename(changing,changing + '.original'); await writeFile(changing,'Different file');
      }
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      if (args[0] === '-count') return '2\n';
      const query = args.at(-1)!;
      return query.includes('陶老师') && query.includes('"public.image"') ? [changing,oversized].join('\0') + '\0' : '';
    };
    const published: string[] = [];
    const result = await createSpotlightSearch({roots:[root],platform:'darwin',run:backend})
      .searchWithStatus(['陶老师','陶教授'],undefined,{imageSearch:{person,phase:'widen'},onHits:hits => {
        published.push(...hits.filter(hit => hit.signature_image?.appearance === 'ink_like').map(hit => hit.path));
      }});
    expect(metadataReads).toBe(4);
    expect(published).not.toContain(changing);
    expect(result.hits.map(hit => hit.path)).toEqual([oversized]);
    expect(result.hits[0].signature_image).toEqual({alias:true,appearance:'unavailable'});
    expect(result).toMatchObject({state:'partial',imageDiagnostics:{appearance:{attempted:2,inkLike:0,unavailable:2}}});
  });

  it('explains empty image results using native counts only, with unavailable roots and filtered index paths distinguished', async () => {
    const person = '林渊', impostor = await file('林渊博.png'), wrong = await file('林渊.png'), stale = join(root, '林渊-other.png');
    metadata.set(wrong, plist('', [], ['com.adobe.pdf']));
    const missing = join(temp, 'absent');
    const backend: Run = async (cmd, args, signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd, args, signal);
      expect(args[2]).toBe(root);
      if (args[0] === '-count') {
        const query = args.at(-1)!;
        return query.includes('*.png') ? '1\n' : query.includes('!=') ? '3\n' : '17\n';
      }
      return args.at(-1)!.includes('"public.folder"') ? '' : [impostor,wrong,stale].join('\0') + '\0';
    };
    const provider = createSpotlightSearch({roots:[root,missing], platform:'darwin', run:backend});
    const result = await provider.searchWithStatus([person], undefined, {imageSearch:{person,phase:'person'}});
    expect(result.state).toBe('partial');
    expect(result.hits).toEqual([]);
    expect(result.imageDiagnostics).toMatchObject({filenameHits:3,folderHits:0,subtreeHits:0,foldersScanned:0,verified:0,
      rejectedName:1,rejectedType:1,rejectedAccess:1,scopedIndexedImages:17,scopedOtherNameHits:3,scopedUntypedImageNames:1,capped:false,
      roots:{configured:2,accepted:1,missing:1,byRoot:[{root:'custom',state:'accepted',filenameHits:3,folderHits:0,scopedUntypedImageNames:1},{root:'custom',state:'missing'}]}});
    expect(JSON.stringify(result.imageDiagnostics)).not.toContain(temp);
  });

  it('reserves a filename page for each approved scope and verifies additional raster types against their actual UTI', async () => {
    const person = '林渊', second = join(temp, 'other');
    await mkdir(second);
    const genuine = join(second, person + '.heif'), disguised = join(second, person + '.bmp');
    await Promise.all([writeFile(genuine, ''),writeFile(disguised, '')]);
    metadata.set(genuine, plist('', [], ['public.heif','public.image']));
    metadata.set(disguised, plist('', [], ['com.adobe.pdf']));
    const backend: Run = async (cmd,args,signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      if (args.at(-1)!.includes('"public.folder"')) return '';
      const paths = args[2] === root ? Array.from({length:32},(_,i) => join(root, '林渊博-' + i + '.png')) : [genuine,disguised];
      return paths.join('\0') + '\0';
    };
    const result = await createSpotlightSearch({roots:[root,second],platform:'darwin',run:backend})
      .searchWithStatus([person],undefined,{imageSearch:{person,phase:'person'}});
    expect(result.hits.map(h => h.path)).toEqual([genuine]);
    expect(result).toMatchObject({state:'partial',imageDiagnostics:{filenameHits:34,rejectedName:32,rejectedType:1,capped:true,
      roots:{byRoot:[{filenameHits:32},{filenameHits:2}]}}});
  });

  it('marks zero indexed items as unconfirmed scope coverage and keeps query errors distinct', async () => {
    const person = '林渊';
    let fail = false;
    const backend: Run = async (cmd,args,signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      if (fail) throw new Error('synthetic mds disconnect');
      return args[0] === '-count' ? '0\n' : '';
    };
    const search = createSpotlightSearch({roots:[root],platform:'darwin',run:backend});
    const request = () => search.searchWithStatus([person],undefined,{imageSearch:{person,phase:'person'}});
    expect(await request()).toMatchObject({state:'partial',imageDiagnostics:{scopedIndexedImages:0,scopedOtherNameHits:0,scopedIndexedItems:0,
      verified:0,errors:0}});
    fail = true;
    expect(await request()).toMatchObject({state:'unavailable',imageDiagnostics:{errors:expect.any(Number),verified:0}});
  });

  it('applies the original scope, type, file identity and byte limit before inspecting embedded signatures', async () => {
    const person = 'Lin Yuan';
    const big = await file('Lin Yuan big.pdf'), fake = await file('Lin Yuan renamed.pdf'), link = join(root,'Lin Yuan shortcut.pdf');
    const outside = join(temp,'Lin Yuan outside.pdf'); await writeFile(outside, minimalPdf(['Signature: Lin Yuan']));
    await symlink(outside, link); await truncate(big, 9 * 1024 * 1024);
    const neutral = await file('Lin Yuan notes.pdf');
    await writeFile(neutral, minimalPdf(['The document contains no signer.']));
    for (const path of [big, link, neutral]) metadata.set(path, plist('', [], ['com.adobe.pdf']));
    const backend: Run = async (cmd,args,signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      expect(args.slice(0,-1)).toEqual(['-0','-onlyin',root,'-literal']);
      expect(args.at(-1)).toContain('org.openxmlformats.wordprocessingml.document');
      return [big,fake,link,outside,neutral].join('\0') + '\0';
    };
    const result = await createSpotlightSearch({roots:[root],platform:'darwin',run:backend}).searchEmbeddedSignatures(person);
    expect(result.hits).toEqual([]);
    expect(result).toMatchObject({state:'partial',diagnostics:{documentsFound:4,inspected:1,unsupported:1,limited:1,rejected:3,unconfirmed:0,matched:0}});
  });

  it('publishes verified signature images even when the named-folder query stalls', async () => {
    const path = await file('沈岚.png');
    metadata.set(path, plist('', [], ['public.image','public.png']));
    const backend: Run = async (cmd,args,signal,stream) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      if (args.at(-1)!.includes('"public.image"')) {stream?.path(path); return path + '\0';}
      return new Promise((_,reject) => signal.addEventListener('abort', () => reject(signal.reason), {once:true}));
    };
    const batches: string[][] = [];
    const index = createSpotlightSearch({roots: [root], platform: 'darwin', run: backend, timeoutMs: 450});
    const result = await index.searchWithStatus(['沈岚'], undefined, {imageSearch: {person: '沈岚', phase: 'person'},
      onHits: hits => batches.push(hits.map(hit => hit.path))});
    expect(result.state).toBe('partial');
    expect(result.hits.map(hit => hit.path)).toEqual([path]);
    expect(batches).toContainEqual([path]);
  });

  it('reserves a bounded subdirectory probe for the exact person folder even when it appears last', async () => {
    const person = '沈岚', folder = join(root, person);
    const folders = Array.from({length: 9}, (_, i) => join(root, person + '-' + i)).concat(folder);
    for (const dir of folders) {await mkdir(dir); metadata.set(dir, plist('', [], ['public.folder']));}
    const path = await file(person + '/签名.png');
    metadata.set(path, plist('', [], ['public.image']));
    const visited = new Set<string>();
    const backend: Run = async (cmd, args, signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd, args, signal);
      if (args.at(-1)!.includes('"public.folder"')) return folders.join('\0') + '\0';
      const dir = args[2];
      if (dir !== root) visited.add(dir);
      return dir === folder ? path + '\0' : '';
    };
    const result = await createSpotlightSearch({roots: [root], platform: 'darwin', run: backend})
      .searchWithStatus([person], undefined, {imageSearch: {person, phase: 'person'}});
    expect(result.state).toBe('partial');
    expect(result.hits.map(hit => hit.path)).toEqual([path]);
    expect(visited.size).toBe(8);
  });

  it('withdraws a streamed image if its metadata no longer supports that file type', async () => {
    const person = '沈岚', path = await file(person + '.png');
    metadata.set(path, plist('', [], ['public.image']));
    const batches: string[][] = [];
    let id = '';
    const backend: Run = async (cmd, args, signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd, args, signal);
      return args.at(-1)!.includes('"public.image"') ? path + '\0' : '';
    };
    const index = createSpotlightSearch({roots: [root], platform: 'darwin', run: backend});
    const result = await index.searchWithStatus([person], undefined, {imageSearch: {person, phase: 'person'}, onHits: hits => {
      batches.push(hits.map(h => h.path));
      if (hits.length) {id = hits[0].id; metadata.set(path, plist('', [], ['com.adobe.pdf']));}
    }});
    expect(batches).toEqual([[path], []]);
    expect(result.hits).toEqual([]);
    await expect(index.detail(id)).rejects.toMatchObject({status: 404});
  });

  it('verifies only bounded body text of the selected version and keeps literal punctuation distinct',async()=>{
    const path=await file('Topic from filename.txt',"Our α' 修正-弦宇宙学 paragraph about cosmology. C++ [B]. "+'x'.repeat(25*1024)+'lateword');
    names=[path];const search=provider();const [hit]=await search.search(['Topic']);
    const verify=(phrase:string)=>search.verify(hit.id,phrase,hit.mtime);
    expect(await verify('α′修正弦宇宙学')).toMatchObject({status:'matched',evidence:expect.stringContaining("α' 修正-弦宇宙学")});
    expect(await verify('C++ [B]')).toMatchObject({status:'matched'});
    for(const phrase of ['from filename','lateword','cosmo','.*'])expect(await verify(phrase)).toMatchObject({status:'unconfirmed'});
    flags.set(path,String(0x40000000));
    expect(await verify('cosmology')).toMatchObject({status:'unconfirmed'});
    flags.clear();
    await expect(search.verify(hit.id,'cosmology',hit.mtime+1)).rejects.toMatchObject({status:409});
    await writeFile(path,'Edited body.');await expect(verify('Edited body')).rejects.toMatchObject({status:409});
    await expect(search.verify(path,'Edited body',hit.mtime)).rejects.toMatchObject({status:404});
  });

  it('discards a verified excerpt if the selected file changes before returning it',async()=>{
    const path=await file('Amber.txt','Synthetic evidence');
    names=[path];
    let armed=false,reads=0;
    const backend:Run=async(cmd,args,signal)=>{
      if(armed && cmd==='/usr/bin/mdls' && args.at(-1)===path && ++reads===2){
        await rename(path,path+'.old');await writeFile(path,'Different evidence');
      }
      return run(cmd,args,signal);
    };
    const search=createSpotlightSearch({roots:[root],platform:'darwin',run:backend});
    const [hit]=await search.search(['Amber']);
    armed=true;
    await expect(search.verify(hit.id,'Synthetic evidence',hit.mtime)).rejects.toMatchObject({status:409});
  });

  it('quotes user literals and filters broad Spotlight candidates using the actual Unicode name', async () => {
    const literal = `RÉSUMÉ—"a'b*?\\c"`;
    const good = await file(`Re\u0301sume\u0301–"a'b*?\\c"\n资料.txt`);
    const wrong = await file(`Resume—"a'bXYc".txt`);
    names = [wrong, good];
    const search = provider();
    const hits = await search.search([literal]);
    expect(hits.map(hit => hit.name)).toEqual([basename(good)]);
    expect(hits[0].id).toMatch(/^spot-[a-f0-9]{32}$/);
    const predicates = run.mock.calls.filter(([command]) => command === '/usr/bin/mdfind').map(([,args]) => args.at(-1));
    expect(predicates[0]).toContain(String.raw`—\"a\'b\*\?\\c\"`);
    expect(await search.detail(hits[0].id)).toMatchObject({path: good});
    expect((await search.search(['*?'])).map(hit => hit.path)).toEqual([good]);
  });

  it.each(['names', 'full'] as const)('streams checked, immediately usable names during %s metadata gathering', async mode => {
    const paper = await file('Amber indices.pdf'), hidden = await file('.Amber indices.pdf');
    const placeholder = await file('Amber indices offline.pdf'), alias = await file('Amber indices alias.pdf');
    const script = await file('Amber indices script.pdf'), unsupported = await file('Amber indices.aux');
    flags.set(placeholder, String(0x40000000));
    metadata.set(alias, plist('', [], ['com.apple.alias-file']));
    await chmod(script, 0o755);
    let release!: () => void;
    const hold = new Promise<void>(resolve => {release = resolve;});
    const backend: Run = async (cmd,args,signal,stream) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      if (args.at(-1)!.includes('kMDItemFSName')) {
        for (const path of [hidden, placeholder, alias, script, unsupported, paper]) stream?.path(path);
        await hold;
      }
      return '';
    };
    const search = createSpotlightSearch({platform:'darwin',roots:[root],run:backend});
    const snapshots: string[][] = [];
    let firstId = '';
    const onHits = (hits: Awaited<ReturnType<typeof search.search>>) => {
      snapshots.push(hits.map(h=>h.path));
      if (hits.length) firstId = hits[0].id;
    };
    const task = mode === 'names' ? search.searchNames(['Amber indices'],new AbortController().signal,onHits) :
      search.searchWithStatus(['Amber indices'],undefined,{onHits});
    try {
      await vi.waitFor(() => expect(firstId).toMatch(/^spot-/), {timeout: 1600});
      await search.action(firstId,'open');
      expect(run.mock.calls.some(([cmd,args]) => cmd === '/usr/bin/open' && args[0] === paper)).toBe(true);
    } finally {release(); await task;}
    expect(snapshots.flat()).toContain(paper);
    expect(new Set(snapshots.flat())).toEqual(new Set([paper]));
  });

  it('keeps cloud documents available for explicit Finder actions without downloading them for a batch', async () => {
    const path = await file('Amber.txt','Private text Amber'); names = bodies = [path];
    flags.set(path, String(0x40000000));
    const onHits = vi.fn(), search = provider();
    const result = await search.searchWithStatus(['Amber'],undefined,{onHits});
    expect(onHits).not.toHaveBeenCalled();
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0].snippet).toBe('');
    await search.action(result.hits[0].id,'open');
    expect(run.mock.calls.some(([cmd,args]) => cmd === '/usr/bin/open' && args[0] === path)).toBe(true);
  });

  it('withdraws an early name or PDF when a later metadata check detects replacement', async () => {
    const path = await file('Amber.pdf');
    const snapshots: string[][] = [];
    let id = '';
    const backend: Run = async (cmd,args,signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      if (args.at(-1)!.includes('kMDItemFSName')) return path+'\0';
      if (args.at(-1)!.includes('kMDItemTextContent == "Red"cdw')) {
        await rename(path,path+'.old');await writeFile(path,'Replacement');
        return path+'\0';
      }
      return '';
    };
    const search = createSpotlightSearch({platform:'darwin',roots:[root],run:backend});
    const result = await search.searchWithStatus(['Amber','Red micas'],undefined,{onHits:hits=>{
      if (hits.length) id=hits[0].id;
      snapshots.push(hits.map(hit=>hit.path));
    }});
    expect(snapshots).toContainEqual([path]);
    expect(snapshots.at(-1)).toEqual([]);
    expect(result.hits).toEqual([]);
    await expect(search.action(id,'open')).rejects.toMatchObject({status:404});
  });

  it('requires literal filename or readable text for emoji and punctuation-only candidates', async () => {
    const lantern = await file('festival 🏮.txt'), plain = await file('festival.txt');
    const text = await file('note.txt', '手帐中记着 🏮 符号。');
    const binary = await file('note.pdf', '%PDF-1.7');
    const star = await file('star*.txt'), keycap = await file('item #️⃣.txt'), hash = await file('item #.txt');
    names = [lantern, plain, star, keycap, hash]; bodies = [text, binary];
    const search = provider();
    const hits = await search.search(['🏮']);
    expect(hits.map(h => h.path).sort()).toEqual([lantern, text].sort());
    expect(hits.find(h => h.path === text)?.snippet).toContain('🏮');
    expect((await search.search(['*'])).map(h => h.path)).toEqual([star]);
    expect((await search.search(['#️⃣'])).map(h => h.path)).toEqual([keycap]);
    const predicates = run.mock.calls.filter(([command]) => command === '/usr/bin/mdfind').map(([,args]) => args.at(-1)!);
    expect(predicates).not.toEqual(expect.arrayContaining([expect.stringContaining('()')]));
    expect(predicates).not.toEqual(expect.arrayContaining([expect.stringContaining('"**"')]));
    expect(predicates).toEqual(expect.arrayContaining([expect.stringContaining(String.raw`kMDItemTextContent == "*\**"cd`)]));
  });

  it.each(["α' 修正弦宇宙学", 'α′修正弦宇宙学'])('discovers and verifies the complete scientific topic %s within the first-pass document budget', async term => {
    const good = await file('α′修正–弦宇宙学.pdf'), imported = await file('item-42.pdf');
    const body = await file('item-10.txt', "合成内容：α' 修正-弦宇宙学。");
    const reordered = await file('α′弦宇宙学修正.pdf'), noPrime = await file('α修正弦宇宙学.pdf');
    const doubled = await file("α''修正弦宇宙学.pdf"), quoted = await file('‘α’修正弦宇宙学.pdf');
    const broad = await file('item-11.txt', 'α 修正弦宇宙学。');
    metadata.set(imported, plist("文献：α'修正 弦宇宙学", [], ['com.adobe.pdf']));
    const queries: string[] = [];
    const backend: Run = async (cmd, args, signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd, args, signal);
      const where = args.at(-1)!;
      queries.push(where);
      const inTitle = where.includes('kMDItemContentTypeTree') && where.includes('kMDItemTitle == "*α′*"cd') &&
        where.includes("kMDItemTitle == \"*α\\'*\"cd");
      const inBody = where.includes('kMDItemTextContent == "*α*"cd') && where.includes('kMDItemTextContent == "*修*"cd');
      return (inTitle ? [noPrime,reordered,doubled,quoted,good,imported] : inBody ? [broad,body] : []).map(path=>path+'\0').join('');
    };
    const search = createSpotlightSearch({platform:'darwin',roots:[root],run:backend});
    const {hits} = await search.searchWithStatus([term],undefined,{preferDocuments:true});
    expect(hits.map(hit=>hit.path).sort()).toEqual([good,imported,body].sort());
    expect(hits.find(hit=>hit.path===imported)?.reasons).toEqual(["标题：文献：α'修正 弦宇宙学"]);
    expect(hits.find(hit=>hit.path===body)).toMatchObject({snippet:"合成内容：α' 修正-弦宇宙学。",reasons:['正文片段命中：'+term]});
    expect(queries.slice(0,3).some(where=>where.includes('kMDItemTitle == "*α′*"cd'))).toBe(true);
    expect(queries.length).toBeLessThanOrEqual(5);
  });

  it.each(['β′', 'β′ 修正', 'beta prime', 'beta prime corrections', 'beta-prime corrections'])(
    'uses the first scoped body query for the standalone retry term %s', async term => {
      const target=await file('sample-1.md', '模型。'+term+'。');
      const near=await file('sample-2.md', 'β and beta are labels. Prime numbers and other corrections appear elsewhere.');
      const predicates:string[]=[];
      const backend:Run=async(cmd,args,signal)=>{
        if(cmd!=='/usr/bin/mdfind') return run(cmd,args,signal);
        const where=args.at(-1)!;
        if(!where.includes('kMDItemTextContent')) return '';
        predicates.push(where);
        return [target,near].join('\0')+'\0';
      };
      const search=createSpotlightSearch({roots:[root],platform:'darwin',run:backend});
      const terms=term==='beta-prime corrections' ? ['β′',term] : [term,'alternate topic'];
      const {hits}=await search.searchWithStatus(terms,undefined,{preferDocuments:true,verifyPhrases:true});
      expect(predicates[0]).toContain('(kMDItemTextContent == "*'+term+'*"cd) && (kMDItemContentTypeTree');
      expect(predicates).toHaveLength(3); // The exact qualifier reuses the existing document query.
      const excerpt='正文片段命中：'+term;
      expect(hits.find(hit=>hit.path===target)?.reasons).toContain(excerpt);
      expect(hits.find(hit=>hit.path===near)?.reasons ?? []).not.toContain(excerpt);
      if(term==='β′') {
        expect(predicates.join('\n')).not.toContain('kMDItemTextContent == "*β*"cd');
        expect(predicates.join('\n')).toContain("kMDItemTextContent == \"*β\\'*\"cd");
      }
    });

  it('dispatches the selected English subject and mixed-script topic as separate first-round body searches', async () => {
    const english = 'string cosmology', mixed = 'α′修正弦宇宙学', longer = 'string cosmology with prime corrections';
    const terms = ['弦宇宙学', longer, 'early universe', 'cosmic evolution', 'prime corrections', 'string theory', mixed, english, 'outside the term limit'];
    const enFile = await file('item-71.txt', 'Synthetic material about string cosmology.');
    const zhFile = await file('item-72.txt', "合成摘录：α' 修正弦宇宙学。");
    const calls: string[] = [];
    const standaloneEnglish = 'kMDItemTextContent == "string"cdw && kMDItemTextContent == "cosmology"cdw';
    const backend: Run = async (cmd,args,signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd,args,signal);
      const where = args.at(-1)!;
      calls.push(where);
      // Neutral names and metadata cannot discover either file. The longer
      // English translation requires extra words that this document lacks.
      if (where.includes('kMDItemTextContent == "*string cosmology*"cd') && where.includes('kMDItemContentTypeTree')) return enFile+'\0';
      if (where.includes('kMDItemTextContent == "*'+mixed+'*"cd')) return zhFile+'\0';
      return '';
    };
    const search = createSpotlightSearch({platform:'darwin',roots:[root],run:backend});
    const legacy = await search.searchWithStatus(terms,undefined,{preferDocuments:true});
    expect(legacy.hits.map(hit=>hit.path)).not.toContain(enFile);
    const legacyCallCount = calls.length;
    calls.length = 0;
    const {hits} = await search.searchWithStatus(terms,undefined,{preferDocuments:true,
      topicTerms:['not dispatched',mixed,english,longer,'outside the term limit']});
    expect(hits.map(hit=>hit.path).sort()).toEqual([enFile,zhFile].sort());
    expect(hits.find(hit=>hit.path===enFile)?.reasons).toContain('正文片段命中：'+english);
    expect(hits.find(hit=>hit.path===zhFile)?.reasons).toContain('正文片段命中：'+mixed);
    const bodyCalls = calls.filter(where=>where.includes('kMDItemTextContent'));
    expect(bodyCalls[0]).toContain('(kMDItemTextContent == "*string cosmology*"cd) && (kMDItemContentTypeTree');
    expect(bodyCalls).toContain('('+standaloneEnglish+')');
    expect(bodyCalls).toHaveLength(5); // Four distinct terms, plus one document-priority query.
    expect(bodyCalls.some(where=>where.includes('kMDItemTextContent == "*弦宇宙学*"cd'))).toBe(true);
    const documentTitles = calls.find(where=>where.includes('kMDItemContentTypeTree') && where.includes('kMDItemFSName'));
    for(const term of [mixed,english]) for(const field of ['kMDItemFSName','kMDItemTitle'])
      expect(documentTitles).toContain(field+' == "*'+term+'*"cd');
    expect(calls.join('\n')).not.toMatch(/not dispatched|outside the term limit/u);
    expect(calls.length).toBeLessThanOrEqual(legacyCallCount);
  });

  it(
  'retrieves full names and weak title aliases by basename and directory across real directories', async () => {
    const parent = await realpath(await mkdtemp(join(tmpdir(),'Butler-search-synthetic-')));
    try {
      const person = '孟澄', first = join(parent,'first'), second = join(parent,'second'), folder = join(first,'孟教授');
      await Promise.all([mkdir(folder,{recursive:true}),mkdir(second)]);
      const exact = join(first,person + '.jpg'), alias = join(second,'孟老师.jpg'), photo = join(folder,'留影.jpg');
      const weakOnly = join(second,'小孟老师.jpg'), decoy = join(second,'孟老师.pdf');
      const ink = await syntheticInkJpeg(), color = await sharp({create:{width:220,height:154,channels:3,background:'#b55223'}}).jpeg().toBuffer();
      await Promise.all([writeFile(exact,color),writeFile(alias,ink),writeFile(photo,color),writeFile(weakOnly,ink),writeFile(decoy,minimalPdf(['Synthetic.']))]);
      const search = createSpotlightSearch({roots:[first,second]});
      const found = await search.searchWithStatus([person],undefined,{imageSearch:{person,phase:'person'}});
      expect(new Set(found.hits.map(h => h.path)), JSON.stringify(found.imageDiagnostics)).toEqual(new Set([exact,alias,photo]));
      expect(found.hits[0]).toMatchObject({path:exact,signature_image:{alias:false,appearance:'other'}});
      expect(found.hits.find(h => h.path === alias)).toMatchObject({signature_image:{alias:true,appearance:'ink_like'},reasons:['文件名称呼命中：孟老师（身份待核实）',expect.stringContaining('本机外观检查')]});
      expect(found.hits.find(h => h.path === photo)).toMatchObject({signature_image:{alias:true,appearance:'other'},reasons:['所在目录称呼命中：孟教授（身份待核实）']});
      expect(found.imageDiagnostics).toMatchObject({filenameHits:1,folderHits:0,aliasSearch:{verified:2},appearance:{attempted:3,inkLike:1,other:2,unavailable:0}});
    } finally {await rm(parent,{recursive:true,force:true});}
  }, 45_000,
);

it('widens bilingual image probes within a single filename or directory component and retains weak ownership', async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(),'butler-bilingual-')));
  const roots = [join(parent,'first'),join(parent,'second')], labelledDir = join(roots[1],'签名（中文）');
  const provider = createSpotlightSearch({roots});
  try {
    const person = '邵澄';
    await Promise.all([mkdir(roots[0]),mkdir(labelledDir,{recursive:true})]);
    const generic = join(roots[0],'signature_English.jpg'), exact = join(roots[0],'邵澄（中文）-簽名.jpg');
    const alias = join(roots[1],'邵教授-signature(English).jpg'), nested = join(labelledDir,'scan002.jpg');
    const negative = [join(roots[0],'Chinese_portrait.jpg'),join(roots[1],'English_signature_template.jpg'),
      join(roots[1],'unlabelled-signature.jpg'),join(parent,'signature_English-outside.jpg')];
    const ink = await syntheticInkJpeg();
    await Promise.all([generic,exact,alias,nested,...negative].map(path => writeFile(path,ink)));
    await writeFile(join(roots[0],'signature_English.pdf'),minimalPdf(['A synthetic signature document.']));

    const first = await provider.searchWithStatus([person],undefined,{imageSearch:{person,phase:'person'}});
    expect(new Set(first.hits.map(h => h.path))).toEqual(new Set([exact,alias]));
    const terms = ['中文签名','Chinese signature','英文签名','English signature'];
    const wide = await provider.searchWithStatus(terms,undefined,{imageSearch:{person,phase:'widen'}});
    expect(new Set(wide.hits.map(h => h.path))).toEqual(new Set([exact,alias,generic,nested]));
    expect(wide.hits.find(h => h.path === nested)?.reasons).toContain('所在目录含签名标记，语种标签：中文');
    expect(wide.hits.find(h => h.path === generic)?.reasons).toContain('文件名含签名标记，语种标签：英文');
    expect(wide.hits.find(h => h.path === generic)?.reasons.join(' ')).not.toMatch(/邵|身份已确认/u);
    expect(wide.imageDiagnostics?.perTerm).toEqual([
      {term:terms[0],filenameHits:1,folderHits:1},{term:terms[1],filenameHits:1,folderHits:1},
      {term:terms[2],filenameHits:3,folderHits:0},{term:terms[3],filenameHits:3,folderHits:0},
    ]);
  } finally {provider.close?.();await rm(parent,{recursive:true,force:true});}
},45_000);

it('keeps a separate result allowance for each requested signature language and the whole multipart person name',async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(),'butler-signature-limit-')));
  const provider = createSpotlightSearch({roots:[root]});
  try {
    const ink = await syntheticInkJpeg(), person = 'Nora Hale';
    const english = join(root,'Z-signature [English].jpg');
    const exact = join(root,'Nora_Hale.jpg'), unrelated = join(root,'Nora-Andrea-Hale.jpg');
    const common = Array.from({length:36},(_,i) => join(root,'A-'+i+'-簽名（中文）.jpg'));
    await Promise.all([english,exact,unrelated,...common].map(path => writeFile(path,ink)));
    const named = await provider.searchWithStatus([person],undefined,{imageSearch:{person,phase:'person'}});
    expect(named.hits.map(h => h.path)).toEqual([exact]);
    const wide = await provider.searchWithStatus(['中文签名','英文签名'],undefined,{imageSearch:{person,phase:'widen'}});
    expect(wide.imageDiagnostics?.capped).toBe(true);
    expect(wide.hits.some(h => h.path === english)).toBe(true);
    expect(wide.hits.some(h => common.includes(h.path))).toBe(true);
  } finally {provider.close?.();await rm(root,{recursive:true,force:true});}
},45_000);

it(
  'locates signatures across sibling directories and distinguishes indexed documents from standalone images', async () => {
    const parent = await realpath(await mkdtemp(join(tmpdir(), 'Butler-search-synthetic-')));
    try {
      const first = join(parent,'first'), second = join(parent,'second');
      await Promise.all([mkdir(first),mkdir(second)]);
      await mkdir(join(first,'签名目录'));
      const person = 'Lin Yuan', png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6amAAAAAASUVORK5CYII=', 'base64');
      const images = [join(first,'Lin Yuan.png'),join(second,'Lin Yuan electronic signature.png')];
      for (const path of images) await writeFile(path,png);
      const pdf = join(first,'Lin Yuan weak.pdf'), wrong = join(first,'Lin Yuan archived.pdf'), docx = join(second,'Lin Yuan form.docx');
      await writeFile(pdf,minimalPdf(['Project member: Lin Yuan.']));
      await writeFile(join(parent,'Lin Yuan signature-outside.pdf'),minimalPdf(['Signature: Lin Yuan.']));
      await writeFile(wrong,minimalPdf(['A different signer.']));
      const ns = 'http://schemas.openxmlformats.org', rel = ns + '/officeDocument/2006/relationships', pack = ns + '/package/2006/relationships';
      const doc = '<w:document xmlns:w="' + ns + '/wordprocessingml/2006/main" xmlns:r="' + rel + '" xmlns:wp="' + ns +
        '/drawingml/2006/wordprocessingDrawing" xmlns:a="' + ns + '/drawingml/2006/main"><w:body><w:p><w:r><w:t>Signature: Lin Yuan</w:t></w:r>' +
        '<w:r><w:drawing><wp:inline><wp:docPr id="1" name="Signature" descr="Signature: Lin Yuan"/><a:graphic><a:graphicData>' +
        '<a:blip r:embed="rImg"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>';
      await writeFile(docx, zipSync({
        '[Content_Types].xml':strToU8('<Types xmlns="' + ns + '/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
        '_rels/.rels':strToU8('<Relationships xmlns="' + pack + '"><Relationship Id="rDoc" Type="' + rel + '/officeDocument" Target="word/document.xml"/></Relationships>'),
        'word/document.xml':strToU8(doc),
        'word/_rels/document.xml.rels':strToU8('<Relationships xmlns="' + pack + '"><Relationship Id="rImg" Type="' + rel + '/image" Target="media/sig.png"/></Relationships>'),
        'word/media/sig.png':png,
      }));
      const search = createSpotlightSearch({roots:[first,second]});
      const narrow = await search.searchWithStatus([person],undefined,{imageSearch:{person,phase:'person'}});
      expect(new Set(narrow.hits.map(h => h.path))).toEqual(new Set(images));
      expect(narrow.imageDiagnostics).toMatchObject({roots:{accepted:2,byRoot:[{filenameHits:1},{filenameHits:1}]}});
      const widened = await search.searchWithStatus(['签名','signature'],undefined,{imageSearch:{person,phase:'widen'}});
      expect(widened.imageDiagnostics?.perTerm).toEqual([{term:'签名',filenameHits:0,folderHits:1},{term:'signature',filenameHits:1,folderHits:0}]);
      const absent = 'archived';
      const empty = await search.searchWithStatus([absent],undefined,{imageSearch:{person:absent,phase:'person'}});
      expect(empty).toMatchObject({state:'complete',hits:[],imageDiagnostics:{scopedIndexedImages:2, scopedOtherNameHits:1, scopedUntypedImageNames:0,
        roots:{byRoot:[{scopedIndexedImages:1,scopedOtherNameHits:1},{scopedIndexedImages:1,scopedOtherNameHits:0}]}}});
      const embedded = await search.searchEmbeddedSignatures(person);
      expect(embedded.diagnostics).toMatchObject({documentsFound:3,inspected:3,matched:1,unconfirmed:1,unsupported:0});
      expect(embedded.hits.map(h => h.path)).toEqual([docx,pdf]);
      expect(embedded.hits[0].embedded_signature).toMatchObject({level:'signature_image_clue',unit:'paragraph',location:1});
      expect(embedded.hits[1].embedded_signature).toMatchObject({level:'person',unit:'page',location:1});
      expect(embedded.hits.every(h => !h.snippet)).toBe(true);
    } finally {await rm(parent,{recursive:true,force:true});}
  },45_000,
);

it(
  'finds scoped signature images by basename and folder using the built-in index', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'Butler-search-synthetic-')));
    const person = '林渊', folder = join(root, person), direct = join(root, person + '.png');
    const nested = join(folder, 'signature.png'), neighbor = join(root, person + '博签名.png'), pdf = join(root, person + '.pdf');
    const generic = join(root, 'signature.png');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6amAAAAAASUVORK5CYII=', 'base64');
    try {
      await mkdir(folder);
      for (const path of [direct, nested, neighbor, generic]) await writeFile(path, png);
      await writeFile(pdf, minimalPdf(['Synthetic paper.']));
      const search = createSpotlightSearch({roots: [root]});
      const narrow = await search.searchWithStatus([person], undefined, {imageSearch: {person, phase: 'person'}});
      expect(narrow.state).toBe('complete');
      expect(new Set(narrow.hits.map(h => h.path))).toEqual(new Set([direct, nested]));
      expect(narrow.hits.find(h => h.path === nested)?.reasons).toContain('所在目录命中：' + person);
      expect(narrow.hits.find(h => h.path === direct)?.reasons).toContain('文件名命中：' + person);
      const rooted = await createSpotlightSearch({roots: [folder]}).searchWithStatus([person], undefined, {imageSearch: {person, phase: 'person'}});
      expect(rooted.hits.map(h => h.path)).toEqual([nested]);
      expect(rooted.hits[0].reasons).toContain('所在目录命中：' + person);
      const wide = await search.searchWithStatus(['signature'], undefined, {imageSearch: {person, phase: 'widen'}});
      expect(wide.hits.find(h => h.path === generic)?.reasons).toEqual(['文件名命中：signature']);
    } finally {await rm(root, {recursive:true, force:true});}
  }, 45_000,
);

it('verifies a protected glaciology phrase even when broad matches fill the PDF shortlist', async () => {
    const topic='glacial albedo';
    const target=await file('survey-42.pdf'), stale=await file('reading-10.docx');
    const substring=await file('reading-11.md','A subglacial albedometer recorded the weather.');
    const scattered=await file('reading-12.md','Glacial deposits. Separately, albedo was measured.');
    const decoys=await Promise.all(Array.from({length:7},(_,i)=>file('Glacial albedo notes '+i+'.pdf')));
    for(const path of [target,...decoys]){
      await writeFile(path,minimalPdf([path===target?'The glacial albedo was measured.':'Glacial deposits and a separate albedo reading.']));
      metadata.set(path,plist('',[],['com.adobe.pdf']));
    }
    const predicates: string[]=[];
    const backend: Run=async(cmd,args,signal)=>{
      if(cmd!=='/usr/bin/mdfind')return run(cmd,args,signal);
      const where=args.at(-1)!;
      if(!where.includes('kMDItemTextContent'))return '';
      predicates.push(where);
      const isPhrase=where.includes('kMDItemTextContent == "*glacial albedo*"cd');
      const isBag=where.includes('kMDItemTextContent == "glacial"cdw && kMDItemTextContent == "albedo"cdw');
      const found=isPhrase?[target,stale,substring]:isBag?[...decoys,scattered,substring,target]:[];
      return found.map(path=>path+'\0').join('');
    };
    const search=createSpotlightSearch({platform:'darwin',roots:[root],run:backend});
    const {hits}=await search.searchWithStatus([topic],undefined,{preferDocuments:true,verifyPhrases:true,topicTerms:[topic]});
    expect(predicates).toHaveLength(2);
    expect(predicates[0]).toContain('(kMDItemTextContent == "*glacial albedo*"cd) && (kMDItemContentTypeTree');
    expect(predicates[1]).toBe('(kMDItemTextContent == "glacial"cdw && kMDItemTextContent == "albedo"cdw)');
    expect(hits.find(hit=>hit.path===stale)).toBeUndefined();
    expect(hits.filter(hit=>hit.reasons.some(reason=>/正文(?:短语|片段命中)：/u.test(reason))).map(hit=>hit.path)).toEqual([target]);
    expect(hits.find(hit=>hit.path===target)?.snippet).toContain('glacial albedo');
    for(const path of [scattered,substring]){
      expect(hits.find(hit=>hit.path===path)).toMatchObject({snippet:'',reasons:['Spotlight 正文索引命中：glacial','Spotlight 正文索引命中：albedo']});
    }
  });

  it('preserves literal apostrophes in filenames, quotations and code outside a scientific topic', async () => {
    names = await Promise.all(["O'Connor.pdf",'O′Connor.pdf',"α'修正.pdf",'α′修正.pdf',"C++['α'].txt","C++['α′].txt",
      "'α'修正'.txt","'α′修正'.txt",'String-Cosmology.pdf','String observations of cosmology.pdf'].map(name=>file(name)));
    const search=provider(), intent={preferDocuments:true};
    for(const [term,expected] of [["O'Connor","O'Connor.pdf"],["α'修正.pdf","α'修正.pdf"],["C++['α']","C++['α'].txt"],
      ["'α'修正'","'α'修正'.txt"],['string cosmology','String-Cosmology.pdf']]){
      const {hits}=await search.searchWithStatus([term],undefined,intent);
      expect(hits.map(hit=>hit.name)).toEqual([expected]);
    }
  });

  it('checks a selected PDF for a visible qualified correction with its actual words and page', async () => {
    const query='beta prime修正的潮汐模型';
    const good=await file('Tidal results.pdf'),near=await file('Tidal samples.pdf'),hidden=await file('Tidal hidden.pdf');
    await writeFile(good,minimalPdf(['Tidal model', 'Ordinary estimate', 'We use beta-prime corrections.']));
    await writeFile(near,minimalPdf(['beta double prime corrections','beta-prime alone','unrelated corrections',
      ...Array<string>(5).fill('other model'),'beta-prime corrections']));
    const source=minimalPdf(['padding padding beta-prime corrections']).toString('latin1');
    const original='20 350 Td (padding padding beta-prime corrections)';
    await writeFile(hidden,Buffer.from(source.replace(original,'20 350 Td 3 Tr (beta-prime corrections)'.padEnd(original.length)),'latin1'));
    names=[good,near,hidden];
    for(const path of names) metadata.set(path,plist('',[],['com.adobe.pdf']));
    const search=provider(), initial=await search.searchWithStatus(['Tidal']);
    async function verify(path:string, signal=new AbortController().signal,startPage?:number) {
      const hit=initial.hits.find(h=>h.path===path)!;
      return search.verifyQualifier(hit.id,query,hit.mtime,signal,startPage);
    }
    const result=await verify(good);
    expect(result).toMatchObject({status:'matched',page:3,phrase:'beta-prime corrections',snippet:expect.stringContaining('beta-prime corrections')});
    const initialRange=await verify(near);
    expect(initialRange).toMatchObject({status:'unconfirmed',checkedFrom:1,checkedThrough:8,nextPage:9,evidence:expect.stringContaining('前 8 页')});
    const continuation=await verify(near,undefined,initialRange.nextPage);
    expect(continuation).toMatchObject({status:'matched',checkedFrom:9,checkedThrough:9,page:9,phrase:'beta-prime corrections'});
    expect(continuation.nextPage).toBeUndefined();
    const last=await verify(hidden);
    expect(last).toMatchObject({status:'unconfirmed',checkedFrom:1,checkedThrough:1,evidence:expect.stringContaining('前 1 页')});
    expect(last.nextPage).toBeUndefined();
    expect(await verify(hidden,undefined,2)).toEqual({status:'unconfirmed',evidence:expect.any(String)});
    await expect(verify(good,AbortSignal.abort())).rejects.toThrow();
    await writeFile(good,minimalPdf(['Changed file']));
    await expect(verify(good)).rejects.toThrow();
  });

  it.runIf(process.platform==='darwin')('checks a DSH-selected independent qualifier inside the same PDF across adjacent lines and explicit order notation', async () => {
    const writer=`ObjC.import('AppKit');function run(args){
      const field=$.NSTextView.alloc.initWithFrame($.NSMakeRect(0,0,480,135));
      field.string=$(args[1]);field.font=$.NSFont.systemFontOfSize(18);
      if(!field.dataWithPDFInsideRect(field.bounds).writeToFileAtomically($(args[0]),true)) throw Error('Synthetic PDF write failed');
    }`;
    const cases=[
      {body:'Our beta-prime\ncorrections are measured.',matched:true},
      {body:'Use O(β′) corrections.',matched:true},
      {body:'Use 𝛽′ corrections.',matched:true},
      {body:'The beta-prime.\nCorrections are discussed.',matched:false},
      {body:'Beta-prime\n\n\ncorrections follow.',matched:false},
      {body:'References\n[1] A study of beta-prime corrections.',matched:false},
      {body:'The formula is O(β″). Alpha-prime corrections.',matched:false},
      {body:'See [1] for beta-prime corrections.',matched:false},
    ];
    for(const [i,{body}] of cases.entries()){
      const path=await file('Synthetic model '+i+'.pdf');names.push(path);metadata.set(path,plist('',[],['com.adobe.pdf']));
      await promisify(execFile)('/usr/bin/osascript',['-l','JavaScript','-e',writer,'--',path,body]);
    }
    const search=provider(), hits=await search.search(['Synthetic model']);
    run.mockClear();
    for(const [i,{matched}] of cases.entries()){
      const hit=hits.find(h=>h.path===names[i])!;
      const proof=await search.verifyLeaderQualifier(hit.id,'beta prime修正的模型',hit.mtime,new AbortController().signal,1,'β′ corrections');
      expect(proof,cases[i].body).toMatchObject({status:matched?'matched':'unconfirmed',checkedFrom:1,checkedThrough:1,textCoverage:'bounded_text'});
      if(matched) expect(proof.phrase).toMatch(/(?:beta-prime\s+corrections|O\(β′\) corrections|𝛽′ corrections)/iu);
    }
    const first=hits[0];
    for(const wrong of ['β′','α′ corrections','β′ corrections for waves','corrections']){
      expect(await search.verifyLeaderQualifier(first.id,'beta prime修正的模型',first.mtime,new AbortController().signal,1,wrong))
        .toEqual({status:'unconfirmed',evidence:expect.any(String)});
    }
    expect(run.mock.calls.some(([command])=>command==='/usr/bin/mdfind')).toBe(false);
  },30000);

  it('distinguishes an image-only page from completed negative text evidence in a local qualifier check',async()=>{
    const blank=await file('Synthetic model blank.pdf'),mixed=await file('Synthetic model partial.pdf');
    await writeFile(blank,minimalPdf(['']));await writeFile(mixed,minimalPdf(['','The ordinary reference model.']));
    names=[blank,mixed];for(const path of names) metadata.set(path,plist('',[],['com.adobe.pdf']));
    const search=provider();
    for(const hit of await search.search(['Synthetic model'])){
      const result=await search.verifyLeaderQualifier(hit.id,'alpha prime修正模型',hit.mtime,new AbortController().signal,1,'α′ 修正');
      expect(result).toMatchObject({status:'unconfirmed',textCoverage:hit.path===blank?'no_text':'limited_text'});
    }
  });

  it.runIf(process.platform==='darwin')('confirms the observed prime and Han phrase on a synthetic PDF page before returning body evidence', async () => {
    const good=await file('synthetic-1.pdf'), near=await file('synthetic-2.pdf'), greek=await file('Tidal qualifier.pdf');
    const writer=`ObjC.import('AppKit');
      function run(args){
        const field=$.NSTextView.alloc.initWithFrame($.NSMakeRect(0,0,480,90));
        field.string=$(args[1]);field.font=$.NSFont.systemFontOfSize(18);
        if(!field.dataWithPDFInsideRect(field.bounds).writeToFileAtomically($(args[0]),true)) throw Error('Cannot write synthetic PDF');
      }`;
    for(const [path,content] of [[good,"α' 修正-弦宇宙学"],[near,'α 修正-弦宇宙学'],[greek,'β″ corrections; β′-corrections']]){
      await promisify(execFile)('/usr/bin/osascript',['-l','JavaScript','-e',writer,'--',path,content],{timeout:5000});
      metadata.set(path,plist('',[],['com.adobe.pdf']));
    }
    bodies=[near,good];
    const term='α′修正弦宇宙学';
    const search=provider();
    const {hits}=await search.searchWithStatus([term],undefined,{preferDocuments:true,verifyPhrases:true});
    expect(hits.map(hit=>hit.path)).toEqual([good]);
    expect(await search.verify(hits[0].id,term,hits[0].mtime)).toMatchObject({status:'matched',page:1,evidence:expect.stringContaining("α' 修正-弦宇宙学")});
    expect(await search.verifyQualifier(hits[0].id,'alpha prime修正的模型',hits[0].mtime,new AbortController().signal))
      .toMatchObject({status:'matched',page:1,phrase:"α' 修正"});
    names=[greek];bodies=[];
    const {hits:[english]}=await search.searchWithStatus(['Tidal qualifier']);
    expect(await search.verifyQualifier(english.id,'beta prime修正的潮汐',english.mtime,new AbortController().signal))
      .toMatchObject({status:'matched',page:1,phrase:'β′-corrections'});
    expect(await search.verify(hits[0].id,'synthetic-1',hits[0].mtime)).toMatchObject({status:'unconfirmed'});
    expect(hits[0].snippet).toBe("α' 修正-弦宇宙学");
    expect(hits[0].reasons).toContain('PDF 第 1 页正文短语：'+term);
  });

  it('finds inflected document names and imported titles in the first pass and verifies the observed word sequence', async () => {
    const named = await file('Silt-matrices.pdf'), cataloged = await file('scan-42.pdf');
    const separated = await file('Silt compaction and color indices.pdf'), substring = await file('Silt indentations.pdf');
    const other = await file('AntiSilt indices.pdf'), reversed = await file('Indices of silt.pdf');
    const bag = await file('field-7.pdf'), authorOnly = await file('credits.pdf');
    metadata.set(cataloged, plist('Silt Indices', [], ['com.adobe.pdf']));
    metadata.set(authorOnly, plist('Untitled', ['Silt Indices'], ['com.adobe.pdf']));
    const queries: string[] = [];
    const backend: Run = async (command, args, signal) => {
      if (command !== '/usr/bin/mdfind') return run(command, args, signal);
      const expression = args.at(-1)!;
      queries.push(expression);
      if (expression.includes('kMDItemTextContent')) return expression.includes('"index"cdw') ? bag + '\0' : '';
      // Only the new first-pass name predicate discovers these files. Deliberately
      // include imprecise Spotlight results to exercise independent local checks.
      if (expression.includes('kMDItemFSName == "*silt*"cd && kMDItemFSName == "*matr*"cd') &&
          expression.includes('kMDItemTitle == "*silt*"cd && kMDItemTitle == "*ind*"cd'))
        return [separated, other, substring, reversed, authorOnly, named, cataloged].join('\0') + '\0';
      return '';
    };
    const search = createSpotlightSearch({platform: 'darwin', roots: [root], run: backend});
    const terms = ['silt matrix', 'silt index'];
    const {hits} = await search.searchWithStatus(terms, undefined, {preferDocuments: true});
    expect(hits.map(hit => hit.path).sort()).toEqual([named, cataloged, bag].sort());
    expect(hits.find(hit => hit.path === named)?.reasons).toEqual(['文件名词形匹配：silt matrix → silt-matrices']);
    expect(hits.find(hit => hit.path === cataloged)?.reasons).toEqual(['标题：Silt Indices']);
    expect(hits.find(hit => hit.path === bag)?.reasons).toEqual(['Spotlight 正文索引命中：silt', 'Spotlight 正文索引命中：index']);
    const first = queries.filter(where => where.includes('kMDItemTitle == "*ind*"cd'));
    expect(first).toHaveLength(1);
    expect(queries.slice(0, 3)).toContain(first[0]);
    expect(first[0]).toContain('kMDItemContentTypeTree');
    expect(first[0]).not.toContain('kMDItemAuthors == "*ind*"');
    expect(queries).toHaveLength(6);
    queries.length = 0;
    await search.search(terms);
    await search.searchWithStatus(['index', 'C++ matrix'], undefined, {preferDocuments: true});
    expect(queries.join(' ')).not.toContain('"*ind*"cd');
    expect(queries.join(' ')).not.toContain('"*matr*"cd');
  });

  it('returns verified Chinese content, title and author evidence and distinguishes index-only matches', async () => {
    const text = await file('notes.md', '记录｜本周的计划由星云团队负责。\n');
    const pdf = await file('document.pdf', '%PDF-1.7');
    const word = await file('old.docx');
    names = [pdf]; bodies = [text, word];
    metadata.set(pdf, plist('星云年报', ['星云 & Co'], ['com.adobe.pdf']));
    const hits = await provider().search(['星云']);
    expect(hits.find(hit => hit.path === text)).toMatchObject({snippet: expect.stringContaining('星云团队'), reasons: expect.arrayContaining(['正文片段命中：星云'])});
    expect(hits.find(hit => hit.path === pdf)).toMatchObject({snippet: '标题：星云年报 · 作者：星云 & Co'});
    expect(hits.find(hit => hit.path === word)).toMatchObject({snippet: '', reasons: ['Spotlight 正文索引命中：星云']});
    expect((await provider().search(['星*云'])).map(h => h.path)).toEqual([]);
  });

  it('ranks Office body-only matches by confirmed component words without asserting a phrase or symbols', async () => {
    const doc = await file('report.docx');
    bodies = [doc];
    const search = provider(), plan = ['opal diffraction'];
    const hits = await search.search(plan);
    const results = rankFileSearchHits('宝石的变彩现象', plan, [hits]);
    expect(results.map(hit => [hit.path, hit.snippet, hit.reasons])).toEqual([
      [doc, '', ['Spotlight 正文索引命中：opal', 'Spotlight 正文索引命中：diffraction']],
    ]);
    expect(await search.search(['opal*diffraction'])).toEqual([]);
    expect(await search.search(['opal "diffraction"'])).toEqual([]);
    const many = await search.search(['one two three four five six seven eight']);
    expect(many[0].reasons).toHaveLength(6);
    expect(many[0].reasons).not.toContain('Spotlight 正文索引命中：seven');
  });

  it('checks a title-matched PDF for a distinguishing body phrase within the existing PDF budget', async () => {
    const subject = 'tidal locking', qualifier = 'lunar libration';
    // The index puts generic two-word hits before a file discovered by its imported title.
    bodies = await Promise.all(Array.from({length: 7}, async (_, i) => {
      const path = await file('survey-' + i + '.pdf');
      await writeFile(path, minimalPdf(['Tidal locking', 'Lunar libration']));
      metadata.set(path, plist('Synthetic survey', [], ['com.adobe.pdf']));
      return path;
    }));
    const target = await file('paper-42.pdf');
    await writeFile(target, minimalPdf(['Tidal locking', 'Lunar libration']));
    metadata.set(target, plist('Notes on tidal locking', [], ['com.adobe.pdf']));
    names = [target];
    const search = provider();
    const {hits} = await search.searchWithStatus([subject, qualifier], undefined, {
      preferDocuments: true, verifyPhrases: true, topicTerms: [subject],
    });
    expect(hits.find(hit => hit.path === target)?.reasons).toEqual(expect.arrayContaining([
      '标题：Notes on tidal locking', 'PDF 第 2 页正文短语：' + qualifier,
    ]));
    // Keep the same six-PDF ceiling and the primary body phrase for candidates with neutral titles.
    expect(hits.filter(hit => hit.label === 'PDF 正文片段')).toHaveLength(6);
    expect(hits.find(hit => hit.path === bodies[0])?.reasons).toContain('PDF 第 1 页正文短语：' + subject);
  });

  it('publishes verified PDF evidence while another late candidate is pending, and checks that candidate too', async () => {
    const subject = 'tidal locking', qualifier = 'lunar libration';
    const paper = await file('Tidal locking.pdf'), late = await file('late.txt', 'Lunar libration.');
    // A partial qualifier on page two must not displace the exact topic on page one.
    await writeFile(paper, minimalPdf(['Tidal locking', 'Lunar light.']));
    metadata.set(paper, plist('', [], ['com.adobe.pdf']));
    let resume!: () => void;
    const published = new Promise<void>(resolve => { resume = resolve; });
    const backend: Run = async (cmd, args, signal) => {
      if (cmd === '/usr/bin/mdfind') {
        const query = args.at(-1)!;
        if (query.includes('kMDItemFSName')) return paper + '\0';
        if (query.includes('"lunar"cdw')) return late + '\0';
        return '';
      }
      if (cmd === '/usr/bin/mdls' && args.at(-1) === late) await published;
      return run(cmd, args, signal);
    };
    try {
      const search = createSpotlightSearch({platform:'darwin', roots:[root], run:backend, timeoutMs:2700});
      const {hits} = await search.searchWithStatus([subject, qualifier, 'lunar'], undefined, {
        preferDocuments:true, verifyPhrases:true, topicTerms:[subject],
        onHits(rows) { if (rows.some(row => row.path === paper && row.label === 'PDF 正文片段')) resume(); },
      });
      const checked = hits.find(hit => hit.path === paper);
      expect(checked?.reasons).toContain('PDF 第 1 页正文短语：' + subject);
      expect(checked?.snippet).not.toContain('Lunar');
      expect(hits.find(hit => hit.path === late)?.snippet).toBe('Lunar libration.');
    } finally {resume();}
  });

  it.each([false, true])('withdraws a title-matched PDF replaced during discovery before checking its qualifier (protected=%s)', async protectedPhrase => {
    const subject = 'tidal locking', qualifier = 'lunar libration';
    const paper = await file('Tidal locking.pdf');
    await writeFile(paper, minimalPdf(['Tidal locking']));
    metadata.set(paper, plist('', [], ['com.adobe.pdf']));
    let replaced = false;
    const backend: Run = async (cmd, args, signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd, args, signal);
      const query = args.at(-1)!;
      if (query.includes('kMDItemFSName') || protectedPhrase && query.includes('kMDItemTextContent == "*tidal locking*"cd')) return paper + '\0';
      if (!replaced && query.includes('"lunar"cdw')) {
        replaced = true;
        await rename(paper, paper + '.old');
        await writeFile(paper, minimalPdf(['Lunar libration']));
        return paper + '\0';
      }
      return '';
    };
    const search = createSpotlightSearch({platform:'darwin', roots:[root], run:backend});
    const snapshots: string[][] = [];
    const {hits} = await search.searchWithStatus([subject,qualifier], undefined, {
      preferDocuments:true, verifyPhrases:true, topicTerms:[subject],
      onHits(rows) { snapshots.push(rows.map(row => row.label)); },
    });
    expect(replaced).toBe(true);
    expect(snapshots.flat()).toContain('Spotlight 索引');
    expect(snapshots.flat()).not.toContain('PDF 正文片段');
    expect(snapshots.at(-1)).toEqual([]);
    expect(hits).toEqual([]);
  });

  it('verifies a locally visible PDF phrase only on an explicit document review', async () => {
    const samples = [
      ['First page.', 'Tidal locking in planets.'],
      ['Tidal systems show a distinct locking effect.'],
      ['Tidal', 'locking in planets.'],
      ['First page.', 'Second page.', 'Tidal locking in planets.'],
      ['Tidal              locking'],
      ['Antitidal lockings'],
      ['Tidal locking'], // Beyond the six-document budget.
    ];
    bodies = await Promise.all(samples.map(async (pages, i) => {
      const path = join(root, 'sample-' + i + '.pdf'); await writeFile(path, minimalPdf(pages));
      metadata.set(path, plist('Synthetic survey', [], ['com.adobe.pdf']));
      return path;
    }));
    const terms = ['tidal locking'];
    const search = provider();
    for (const intent of [{preferDocuments: true}, {verifyPhrases: true}]) {
      const result = await search.searchWithStatus(terms, undefined, intent);
      expect(result.hits.every(hit => !hit.snippet)).toBe(true);
    }
    const snapshots: {id:string; label:string}[][] = [];
    const result = await search.searchWithStatus(terms, undefined, {preferDocuments: true, verifyPhrases: true,
      onHits: hits => snapshots.push(hits.map(({id,label}) => ({id,label})))});
    const verified = result.hits.filter(hit => hit.label === 'PDF 正文片段');
    expect(verified.map(hit => [hit.path, hit.snippet])).toEqual([[bodies[0], 'Tidal locking in planets.']]);
    expect(verified[0].reasons).toEqual(expect.arrayContaining(['PDF 第 2 页正文短语：tidal locking', '标题：Synthetic survey']));
    const pdfLabels = snapshots.flatMap(rows => rows.filter(row => row.id === verified[0].id).map(row => row.label));
    expect(pdfLabels[0]).toBe('Spotlight 索引');
    expect(pdfLabels.at(-1)).toBe('PDF 正文片段');
    expect(summarizeFileEvidence(result.hits, terms).clues[0]).toMatchObject({snippetPhrase: 1, indexOnly: 6});
  });

  it('publishes a PDF discovered only by literal components after confirming the visible punctuation', async () => {
    const labels = [['Common text.', 'Mason-River rule'], ['Mason River rule'], ['Mason', 'River rule'], ['code A'], ['code A*']];
    bodies = await Promise.all(labels.map(async (pages, i) => {
      const path = join(root, 'specimen-' + i + '.pdf'); await writeFile(path, minimalPdf(pages));
      metadata.set(path, plist('Synthetic report', [], ['com.adobe.pdf']));
      return path;
    }));
    const search = provider(), term = 'Mason-River rule', review = {preferDocuments: true, verifyPhrases: true};
    expect((await search.searchWithStatus([term], undefined, {preferDocuments: true})).hits).toEqual([]);
    const result = await search.searchWithStatus([term], undefined, review);
    expect(result.hits.map(hit => [hit.path, hit.snippet])).toEqual([[bodies[0], term]]);
    expect(result.hits[0].reasons).toEqual(['PDF 第 2 页正文短语：' + term, '标题：Synthetic report']);
    expect((await search.detail(result.hits[0].id)).path).toBe(bodies[0]);
    const symbols = await search.searchWithStatus(['code A*'], undefined, review);
    expect(symbols.hits.map(hit => hit.path)).toEqual([bodies[4]]);
    const mixed = await search.searchWithStatus(['Common text', term], undefined, review);
    expect(mixed.hits.find(hit => hit.path === bodies[0])?.snippet).toBe(term);
  });

  it.runIf(process.platform === 'darwin')('keeps index evidence for unreadable PDFs and file types unsuitable for local extraction', async () => {
    const damaged = await file('damaged.pdf', '%PDF-invalid');
    const executable = join(root, 'marked.pdf'); await writeFile(executable, minimalPdf(['Tidal locking']));
    const blocked = join(root, 'application.pdf'); await writeFile(blocked, minimalPdf(['Tidal locking']));
    await chmod(executable, 0o755);
    const large = join(root, 'large.pdf'); await writeFile(large, minimalPdf(['Tidal locking'])); await truncate(large, 8 * 1024 * 1024 + 1);
    const locked = join(root, 'locked.pdf');
    const encrypt = "ObjC.import('PDFKit'); const doc = $.PDFDocument.alloc.initWithData($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile);" +
      " const opts = $.NSMutableDictionary.dictionary; opts.setObjectForKey($('fixture-only'), $.PDFDocumentUserPasswordOption);" +
      " opts.setObjectForKey($('fixture-owner'), $.PDFDocumentOwnerPasswordOption); const data = doc.dataRepresentationWithOptions(opts);" +
      " if (!$.PDFDocument.alloc.initWithData(data).isLocked) throw Error('fixture must require a password');" +
      " ObjC.unwrap(data.base64EncodedStringWithOptions(0));";
    await writeFile(locked, Buffer.from(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', encrypt],
      {input: minimalPdf(['Tidal locking']), encoding: 'utf8', timeout: 3000}), 'base64'));
    bodies = [damaged, executable, blocked, locked, large];
    for (const path of bodies) metadata.set(path, plist('', [], ['com.adobe.pdf', path === blocked ? 'public.executable' : 'public.data']));
    const result = await provider().searchWithStatus(['tidal locking'], undefined, {preferDocuments: true, verifyPhrases: true});
    expect(result.hits).toHaveLength(5);
    expect(result.hits.filter(hit => hit.label !== 'Spotlight 索引' || hit.snippet).map(hit => hit.name)).toEqual([]);
  });

  it('rejects invisible and white-on-white PDF words with valid text coordinates', async () => {
    const template = minimalPdf(['XXXXXXXXXXXXTidal locking']).toString('latin1');
    const before = '20 350 Td (XXXXXXXXXXXXTidal locking)';
    bodies = await Promise.all(['3 Tr', '1 1 1 rg'].map(async (mode, i) => {
      const path = join(root, 'invisible-' + i + '.pdf');
      // Preserve the stream's byte length and xref offsets.
      const replacement = ('20 350 Td ' + mode + ' (Tidal locking)').padEnd(before.length);
      await writeFile(path, Buffer.from(template.replace(before, replacement), 'latin1'));
      metadata.set(path, plist('', [], ['com.adobe.pdf']));
      return path;
    }));
    const result = await provider().searchWithStatus(['tidal locking'], undefined, {preferDocuments: true, verifyPhrases: true});
    expect(result.hits).toHaveLength(2);
    expect(result.hits.every(hit => hit.label === 'Spotlight 索引' && !hit.snippet)).toBe(true);
  });

  it.skipIf(process.platform==='win32')('revokes a PDF replaced with a symlink before the verified file is opened', async () => {
    const path = join(root, 'document.pdf'), outside = join(temp, 'other.pdf');
    await writeFile(path, minimalPdf(['Tidal and locking elsewhere']));
    await writeFile(outside, minimalPdf(['Tidal locking']));
    bodies = [path]; metadata.set(path, plist('', [], ['com.adobe.pdf']));
    let reads = 0;
    const backend: Run = async (cmd, args, signal) => {
      if (cmd === '/usr/bin/mdls' && args.at(-1) === path && ++reads === 3) {
        await rename(path, path + '.old'); await symlink(outside, path);
      }
      return run(cmd, args, signal);
    };
    const search = createSpotlightSearch({platform: 'darwin', roots: [root], run: backend});
    const result = await search.searchWithStatus(['tidal locking'], undefined, {preferDocuments: true, verifyPhrases: true});
    expect(reads).toBe(3);
    expect(result.hits).toEqual([]);
  });

  it('rejects escapes, symlinks, hidden paths, packages and non-regular files from a stale index', async () => {
    const visible = await file('report.md');
    const outside = join(temp, 'report.md'); await writeFile(outside, 'private');
    const link = join(root, 'linked'); await symlink(temp, link);
    const leafLink = join(root, 'report-link.md'); await symlink(outside, leafLink);
    const hidden = await file('.report.md');
    const flagHidden = await file('report-flag.md'); flags.set(flagHidden, '32768');
    const bundle = join(root, 'Synthetic.app'); await mkdir(bundle);
    const bundleFile = join(bundle, 'report.md'); await writeFile(bundleFile, 'private');
    const custom = join(root, 'Synthetic.custom'); await mkdir(custom);
    metadata.set(custom, plist('', [], ['com.apple.package']));
    const customFile = join(custom, 'report.md'); await writeFile(customFile, 'private');
    const directory = join(root, 'report'); await mkdir(directory);
    names = [outside, join(link, 'report.md'), leafLink, hidden, flagHidden, bundleFile, customFile, directory, visible];
    const hits = await provider().search(['report']);
    expect(hits.map(hit => hit.path)).toEqual([visible]);
    expect(run.mock.calls.filter(([command, args]) => command === '/usr/bin/mdls' && [outside, leafLink, hidden, flagHidden, bundleFile, customFile].includes(args.at(-1)!))).toHaveLength(0);
  });

  it('checks opaque IDs, original file identity, and scope again for preview and explicit Finder actions', async () => {
    const actual = await file('record.txt', 'actual contents');
    const fake = join(temp, 'outside.txt'); await writeFile(fake, 'outside');
    names = [actual];
    const search = provider();
    const [hit] = await search.search(['record']);
    expect((await search.detail(hit.id)).chunks).toContainEqual({label: '文件正文', text: 'actual contents'});
    await search.action(hit.id, 'reveal'); await search.action(hit.id, 'open');
    const launches = () => run.mock.calls.filter(([cmd]) => cmd === '/usr/bin/open').map(([,args]) => args);
    expect(launches()).toEqual([['-R', actual], [actual]]);
    await expect(search.detail(actual)).rejects.toMatchObject({status: 404});
    await rename(actual, actual + '.old'); await writeFile(actual, 'replacement');
    await expect(search.detail(hit.id)).rejects.toMatchObject({status: 409}); await expect(search.action(hit.id, 'open')).rejects.toMatchObject({status: 409});
    await rm(actual); await expect(search.detail(hit.id)).rejects.toMatchObject({status: 404});
    await symlink(fake, actual); await expect(search.action(hit.id, 'reveal')).rejects.toMatchObject({status: 404});
    expect(launches()).toHaveLength(2);
  });

  it('rechecks a parent that became a Finder package or was marked hidden after discovery', async () => {
    const directory = join(root, 'Reports'); await mkdir(directory);
    const path = join(directory, 'report.txt'); await writeFile(path, 'sample');
    names = [path];
    const search = provider(), [hit] = await search.search(['report']);
    flags.set(directory, '32768');
    await expect(search.action(hit.id, 'reveal')).rejects.toThrow();
    flags.delete(directory);
    metadata.set(directory, plist('Reports', [], ['com.apple.package']));
    await expect(search.detail(hit.id)).rejects.toThrow();
    await expect(search.action(hit.id, 'open')).rejects.toThrow();
    expect(run.mock.calls.filter(([cmd]) => cmd === '/usr/bin/open')).toHaveLength(0);
  });

  it('caps previews and rejects opening executable extensions, modes and metadata', async () => {
    const script = await file('report.command', '#!/bin/sh');
    const mode = await file('report-mode.txt'); await chmod(mode, 0o755);
    const type = await file('report-type.pdf'); metadata.set(type, plist('report', [], ['public.executable']));
    const big = await file('report-long.txt', 'x'.repeat(100_000) + 'END');
    names = [script, mode, type, big];
    const search = provider(), hits = await search.search(['report']);
    expect(hits).toHaveLength(4);
    for (const hit of hits.filter(h => h.path !== big)) {
      await expect(search.action(hit.id, 'open')).rejects.toThrow(/Finder|文件管理器/u);
      await search.action(hit.id, 'reveal');
    }
    const detail = await search.detail(hits.find(h => h.path === big)!.id);
    expect(detail.limited).toBe(true);
    expect(detail.chunks.at(-1)!.text.length).toBeLessThan(30_000);
    expect(detail.chunks.at(-1)!.text).not.toContain('END');
  });

  it('retains a streamed, safely verified match when the name query and later body queries time out', async () => {
    const path = await file('Amber.txt', 'synthetic text'), hidden = await file('.Amber.txt', 'private');
    const stall = (signal: AbortSignal) => new Promise<string>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
    const backend: Run = async (command, args, signal, stream) => {
      if (command !== '/usr/bin/mdfind') return run(command, args, signal);
      if (args.at(-1)!.includes('kMDItemFSName')) {
        stream?.path(path);
        stream?.path(hidden);
      }
      return stall(signal);
    };
    const search = createSpotlightSearch({platform: 'darwin', roots: [root], run: backend, timeoutMs: 500});
    const result = await search.searchWithStatus(['Amber']);
    expect(result.state).toBe('partial');
    expect(result.hits.map(hit => hit.path)).toEqual([path]);
    expect((await search.detail(result.hits[0].id)).chunks).toContainEqual({label: '文件正文', text: 'synthetic text'});
  });

  it('retains verified hits when another file stalls during metadata inspection', async () => {
    const good = await file('Amber A.txt'), stalled = await file('Amber B.txt');
    names = [good, stalled];
    const backend: Run = async (command, args, signal) => {
      if (command === '/usr/bin/mdls' && args.at(-1) === stalled)
        return new Promise<string>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
      return run(command, args, signal);
    };
    const search = createSpotlightSearch({platform: 'darwin', roots: [root], run: backend, timeoutMs: 450});
    const result = await search.searchWithStatus(['Amber']);
    expect(result.state).toBe('partial');
    expect(result.hits.map(hit => hit.path)).toEqual([good]);
  });

  it('ranks names across scopes before spending metadata slots or running broad text searches', async () => {
    const other = join(temp, 'other'); await mkdir(other);
    const exact = join(other, 'Amber.pdf'); await writeFile(exact, 'synthetic');
    const related = await Promise.all(Array.from({length: 32}, (_, i) => file('Amber-' + i + '.txt')));
    const inspected: string[] = [], queries: string[] = [];
    const backend: Run = async (command, args, signal) => {
      if (command === '/usr/bin/mdfind') {
        const expression = args.at(-1)!; queries.push(expression);
        if (expression.includes('kMDItemTextContent')) return '';
        return (args.includes(root) ? related : [exact]).map(path => path + '\0').join('');
      }
      if (command === '/usr/bin/mdls') inspected.push(args.at(-1)!);
      return run(command, args, signal);
    };
    const search = createSpotlightSearch({platform: 'darwin', roots: [root, other], run: backend});
    const result = await search.searchWithStatus(['Amber', 'a']);
    expect(result.hits[0].path).toBe(exact);
    expect(result.state).toBe('partial');
    expect(inspected).toContain(exact);
    expect(inspected.filter(path => path !== root && path !== other)).toHaveLength(12);
    expect(queries).toHaveLength(3);
    expect(queries.filter(expression => expression.includes('kMDItemTextContent'))).toHaveLength(1);
    expect(queries.every(expression => !expression.includes('"*a*"'))).toBe(true);
  });

  it('retains a late strong indexed paper alongside many weak code filenames and broad body matches', async () => {
    const papers = join(temp, 'papers'), spare = join(temp, 'empty'); await mkdir(papers); await mkdir(spare);
    const target = join(papers, 'specimen-73.pdf'); await writeFile(target, 'synthetic PDF');
    const code = await Promise.all(Array.from({length: 32}, (_, i) => file('Amber-' + i + '.ts')));
    const bodyReads: string[] = [], namesRead: string[] = [];
    const backend: Run = async (command, args, signal) => {
      if (command !== '/usr/bin/mdfind') return run(command, args, signal);
      const expression = args.at(-1)!, inPapers = args.includes(papers), inCode = args.includes(root);
      if (expression.includes('kMDItemFSName')) {
        namesRead.push(expression);
        return inCode && !expression.includes('kMDItemContentTypeTree') ? code.join('\0') + '\0' : '';
      }
      bodyReads.push(expression);
      // The unfiltered first page is full of code. The document query can
      // still establish two indexed words without manufacturing a body quote.
      if (expression.includes('kMDItemContentTypeTree')) return inPapers && expression.includes('diffraction') ? target + '\0' : '';
      return inCode ? code.join('\0') + '\0' : '';
    };
    const search = createSpotlightSearch({platform: 'darwin', roots: [root, spare, papers], run: backend});
    const result = await search.searchWithStatus(['琥珀的变彩', 'opal diffraction', 'Amber spectrum', 'Amber', 'string'],
      undefined, {preferDocuments: true});
    expect(result.hits[0]).toMatchObject({path: target, snippet: '',
      reasons: ['Spotlight 正文索引命中：opal', 'Spotlight 正文索引命中：diffraction']});
    expect(bodyReads[0]).toContain('kMDItemTextContent == "opal"cdw && kMDItemTextContent == "diffraction"cdw');
    expect(bodyReads[0]).toContain('kMDItemContentTypeTree');
    expect(namesRead[0]).not.toContain('"*Amber*"');
    expect(namesRead[0]).not.toContain('"*string*"');
    expect(bodyReads.some(q => !q.includes('kMDItemContentTypeTree'))).toBe(true);
    expect(run.mock.calls.filter(([command, args]) => command === '/usr/bin/mdls' && args.at(-1) === target)).toHaveLength(1);
    expect(result.hits.some(hit => code.includes(hit.path))).toBe(true);
  });

  it('bounds low-value metadata reads after verifying a document with two indexed words', async () => {
    const paper = await file('2402.01010.pdf');
    const code = await Promise.all(Array.from({length: 32}, (_, i) => file('Tidal simulator ' + i + '.ts')));
    const backend: Run = async (cmd, args, signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd, args, signal);
      const expression = args.at(-1)!;
      if (expression.includes('kMDItemTextContent == "locking"cdw')) return paper + '\0';
      return expression.includes('kMDItemFSName == "*tidal*"') ? code.join('\0') + '\0' : '';
    };
    const search = createSpotlightSearch({platform: 'darwin', roots: [root], run: backend});
    const result = await search.searchWithStatus(['潮汐锁定', 'tidal locking', 'locking', 'tidal'], undefined, {preferDocuments: true});
    expect(result.hits[0].path).toBe(paper);
    expect(result.hits).toHaveLength(12);
    expect(result.state).toBe('partial');
    const filesRead = run.mock.calls.filter(([cmd, args]) => cmd === '/usr/bin/mdls' && args.at(-1) !== root);
    expect(new Set(filesRead.map(([, args]) => args.at(-1))).size).toBe(12);
    expect(filesRead).toHaveLength(13); // The paper was rediscovered and its identity rechecked.
  });

  it('checks each directory and file once for name and body evidence discovered in the same pass', async () => {
    const folder = join(root, 'papers'); await mkdir(folder);
    const paper = join(folder, 'Amber.md'); await writeFile(paper, 'An Amber result.');
    names = [paper]; bodies = [paper];
    const result = await provider().searchWithStatus(['Amber']);
    expect(result.state).toBe('complete');
    expect(result.hits[0].reasons).toEqual(expect.arrayContaining(['文件名命中：Amber', '正文片段命中：Amber']));
    const inspected = run.mock.calls.filter(([command]) => command === '/usr/bin/mdls').map(([,args]) => args.at(-1));
    expect(inspected).toEqual([root, folder, paper]);
    expect(run.mock.calls.filter(([command]) => command === '/usr/bin/stat')).toHaveLength(2);
  });

  it.each(['.txt', '.pdf'])('revokes a %s hit replaced between its name and indexed body discoveries', async extension => {
    const path = await file('Amber' + extension, 'original');
    const backend: Run = async (cmd, args, signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd, args, signal);
      const expression = args.at(-1)!;
      if (expression.includes('kMDItemFSName')) return path + '\0';
      if (expression.includes('kMDItemTextContent == "Red"cdw')) {
        await rename(path, path + '.old');
        await writeFile(path, 'Red micas replacement');
        return path + '\0';
      }
      return '';
    };
    const search = createSpotlightSearch({platform: 'darwin', roots: [root], run: backend});
    const [old] = await search.search(['Amber']);
    const result = await search.searchWithStatus(['Amber', 'Red micas']);
    expect(result.hits).toEqual([]);
    await expect(search.detail(old.id)).rejects.toMatchObject({status: 404});
  });

  it('revokes a hit when its scope becomes a Finder package before a second body discovery', async () => {
    const path = await file('Amber.pdf');
    const backend: Run = async (cmd, args, signal) => {
      if (cmd !== '/usr/bin/mdfind') return run(cmd, args, signal);
      const expression = args.at(-1)!;
      if (expression.includes('kMDItemFSName')) return path + '\0';
      if (!expression.includes('kMDItemTextContent == "Red"cdw')) return '';
      metadata.set(root, plist('', [], ['com.apple.package']));
      return path + '\0';
    };
    const search = createSpotlightSearch({platform: 'darwin', roots: [root], run: backend});
    expect((await search.searchWithStatus(['Amber', 'Red micas'])).hits).toEqual([]);
  });

  it('does not use an overlapping inner root to bypass a package ancestor', async () => {
    const folder = join(root, 'archive'), inner = join(folder, 'visible');
    await mkdir(inner, {recursive: true});
    const unsafe = join(inner, 'Amber.txt'); await writeFile(unsafe, 'private');
    const visible = await file('Amber.md');
    metadata.set(folder, plist('', [], ['com.apple.package']));
    names = [unsafe, visible];
    const search = createSpotlightSearch({platform: 'darwin', roots: [inner, root], run});
    expect((await search.search(['Amber'])).map(hit => hit.path)).toEqual([visible]);
    expect(run.mock.calls.some(([cmd, args]) => cmd === '/usr/bin/mdls' && args.at(-1) === unsafe)).toBe(false);
  });

  it.each(['package', 'invisible', 'flags'])('rejects a %s root before Spotlight discovery, including its configured descendant', async mode => {
    const inner = join(root, 'visible'); await mkdir(inner);
    if (mode === 'flags') flags.set(root, '32768');
    if (mode === 'package') metadata.set(root, plist('', [], ['com.apple.package']));
    if (mode === 'invisible') metadata.set(root, '<plist><dict><key>kMDItemFSInvisible</key><integer>1</integer></dict></plist>');
    const search = createSpotlightSearch({platform: 'darwin', roots: [inner, root], run});
    expect(await search.searchWithStatus(['Amber'])).toMatchObject({state: 'unavailable', hits: []});
    expect(run.mock.calls.some(([cmd]) => cmd === '/usr/bin/mdfind')).toBe(false);
  });

  it('rechecks scope metadata after an index disconnect between retrieval rounds', async () => {
    const found = await file('Tidal reference.txt');
    names = [found];
    let unreadable = false, observedFailure = false;
    const index = createSpotlightSearch({platform: 'darwin', roots: [root], run: async (cmd, args, signal) => {
      if (unreadable && cmd === '/usr/bin/mdls' && args.at(-1) === root) {
        unreadable = false;
        observedFailure = true;
        throw Error('synthetic disconnected metadata service');
      }
      return run(cmd, args, signal);
    }});
    expect((await index.searchWithStatus(['Tidal'])).state).toBe('complete');
    unreadable = true;
    const retry = await index.searchWithStatus(['Tidal reference']);
    expect(observedFailure).toBe(true);
    expect(retry).toMatchObject({state:'complete', diagnostics:{rootMetadataRetries:1,filenameFallback:false}});
    expect(retry.hits.map(hit => hit.path)).toEqual([found]);
  });

  it('applies current package flags on recovery and reports persistent scope metadata failure separately', async () => {
    let attempts = 0, packageAfterDisconnect = true;
    const index = createSpotlightSearch({platform: 'darwin', roots:[root], run: async (cmd,args,signal)=>{
      if (cmd === '/usr/bin/mdls' && args.at(-1) === root) {
        if (attempts++ && packageAfterDisconnect) return plist('', [], ['com.apple.package']);
        throw Error('synthetic metadata unavailable');
      }
      return run(cmd,args,signal);
    }});
    expect(await index.searchWithStatus(['Tidal'])).toMatchObject({state:'unavailable',reason:expect.stringContaining('没有可访问'),diagnostics:{rootMetadataRetries:1}});
    attempts = 0;
    packageAfterDisconnect = false;
    const failed = await index.searchWithStatus(['Tidal']);
    expect(failed).toMatchObject({state:'unavailable',reason:expect.stringContaining('元数据'),diagnostics:{rootMetadataRetries:3}});
    expect(attempts).toBe(4);
    expect(run.mock.calls.some(([cmd])=>cmd === '/usr/bin/mdfind')).toBe(false);
  });

  it('tries a filename-only lookup after every discovery query disconnects and preserves its partial coverage', async () => {
    const found = await file('Tidal report.txt');
    const predicates: string[] = [];
    const index = createSpotlightSearch({platform:'darwin',roots:[root],run: async (cmd,args,signal)=>{
      if (cmd === '/usr/bin/mdfind') {
        const predicate = args.at(-1)!;
        predicates.push(predicate);
        if (!predicate.includes('kMDItemTextContent') && !predicate.includes('kMDItemTitle') && !predicate.includes('kMDItemAuthors')) return found + '\0';
        throw Error('synthetic disconnected metadata service');
      }
      return run(cmd,args,signal);
    }});
    const result = await index.searchWithStatus(['Tidal']);
    expect(result).toMatchObject({state:'partial',diagnostics:{filenameFallback:true},reason:expect.stringContaining('文件名')});
    expect(predicates.filter(predicate=>predicate.includes('kMDItemTextContent'))).toHaveLength(1);
    expect(predicates.at(-1)).toContain('kMDItemFSName');
    expect(result.hits.map(hit=>hit.path)).toEqual([found]);
  });

  it('cancels recovery before issuing another scope metadata request', async () => {
    const abort = new AbortController(), reason = Error('search was closed');
    let attempts = 0;
    const index = createSpotlightSearch({platform:'darwin',roots:[root],run: async (cmd,args,signal)=>{
      if (cmd === '/usr/bin/mdls' && args.at(-1) === root) {
        attempts++;
        setTimeout(()=>abort.abort(reason), 10);
        throw Error('synthetic disconnected metadata service');
      }
      return run(cmd,args,signal);
    }});
    await expect(index.searchWithStatus(['Tidal'], abort.signal)).rejects.toBe(reason);
    expect(attempts).toBe(1);
    expect(run.mock.calls.some(([cmd])=>cmd === '/usr/bin/mdfind')).toBe(false);
  });

  it('keeps an unchanged hit retryable during a metadata outage while refusing verification until safe', async () => {
    const path = await file('Tidal note.txt','qualifier in the body');
    names = [path];
    let outage = '', removeDuringRead = false;
    const index = createSpotlightSearch({platform:'darwin',roots:[root],run:async(cmd,args,signal)=>{
      if (cmd === '/usr/bin/mdls' && args.at(-1) === outage) {
        if (removeDuringRead) await rm(path);
        throw Error('private metadata detail');
      }
      return run(cmd,args,signal);
    }});
    const [hit] = await index.search(['Tidal']);
    for (outage of [root,path]) {
      await expect(index.verify(hit.id,'qualifier',hit.mtime)).rejects.toMatchObject({status:503,message:'Spotlight 暂时无法读取文件元数据。'});
    }
    outage = '';
    expect((await index.verify(hit.id,'qualifier',hit.mtime)).status).toBe('matched');
    outage = path;
    removeDuringRead = true;
    await expect(index.verify(hit.id,'qualifier',hit.mtime)).rejects.toMatchObject({status:404});
  });

  it('distinguishes a completed miss, unavailable source, partial query failure and caller cancellation', async () => {
    expect(await provider().searchWithStatus(['Amber'])).toEqual({state: 'complete', hits: []});
    const backend: Run = async () => {throw Error('synthetic index unavailable');};
    const offline = createSpotlightSearch({platform: 'darwin', roots: [root], run: backend});
    expect(await offline.searchWithStatus(['Amber'])).toMatchObject({state: 'unavailable', hits: []});
    await expect(offline.search(['Amber'])).rejects.toThrow('Spotlight');
    const controller = new AbortController(), cancelled = Error('caller cancelled');
    const partial = createSpotlightSearch({platform: 'darwin', roots: [root], run: async (cmd, args, signal) => {
      if (args.at(-1)!.includes('kMDItemTextContent')) throw Error('body index unavailable');
      return run(cmd, args, signal);
    }});
    expect(await partial.searchWithStatus(['Amber'])).toMatchObject({state: 'partial', hits: []});
    const cancelling = createSpotlightSearch({platform: 'darwin', roots: [root], run: async () => {
      controller.abort(cancelled);
      return '';
    }});
    await expect(cancelling.searchWithStatus(['Amber'], controller.signal)).rejects.toBe(cancelled);
  });

  it('shares four child process slots across simultaneous searches and cancels queued work', async () => {
    let active = 0, peak = 0, calls = 0;
    const slow: Run = async (_command, _args, signal) => {
      active++; peak = Math.max(peak, active); calls++;
      try {
        await new Promise<void>((_ok, fail) => signal.addEventListener('abort', () => fail(signal.reason), {once: true}));
        return '';
      } finally {active--;}
    };
    const roots = await Promise.all(['first', 'second', 'third'].map(async name => {const dir = join(root, name); await mkdir(dir); return dir;}));
    const search = createSpotlightSearch({platform: 'darwin', roots, run: slow});
    const first = new AbortController(), second = new AbortController();
    const results = Promise.allSettled([search.search(['a','b','c','d','e'], first.signal), search.search(['f','g','h','i','j'], second.signal)]);
    await vi.waitFor(() => expect(active).toBe(4));
    first.abort(); second.abort();
    expect((await results).map(v => v.status)).toEqual(['rejected', 'rejected']);
    expect({active, peak, calls}).toEqual({active: 0, peak: 4, calls: 4});
  });

  it('stops before querying on caller abort and reports unavailability on an unsupported host', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(provider().search(['record'], controller.signal)).rejects.toThrow();
    const unsupported = createSpotlightSearch({roots: [root], platform: 'aix', run});
    expect(unsupported.available).toBe(false); await expect(unsupported.search(['record'])).rejects.toThrow('Spotlight');
    expect(run).not.toHaveBeenCalled();
  });
});

it.runIf(process.platform === 'darwin')(
  'retrieves synthetic inflected filenames and embedded PDF titles from the built-in document index', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'Butler-search-synthetic-')));
    const named = 'Silt matrices.pdf', cataloged = 'specimen-42.pdf', decoy = 'Silt attenuation indices.pdf';
    try {
      for (const name of [named, cataloged, decoy]) await writeFile(join(root, name), minimalPdf(['Neutral fixture body.']));
      const file = join(root, cataloged);
      await promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `
        ObjC.import('PDFKit');
        function run(args) {
          const url = $.NSURL.fileURLWithPath(args[0]), pdf = $.PDFDocument.alloc.initWithURL(url);
          pdf.documentAttributes = $.NSDictionary.dictionaryWithObjectForKey($(args[1]), $.PDFDocumentTitleAttribute);
          if (!pdf.writeToURL(url)) throw Error('Cannot write fixture title');
        }`, '--', file, 'Silt Indices'], {timeout: 5000});
      const search = createSpotlightSearch({roots: [root]});
      const terms = ['silt matrix', 'silt index'];
      expect(await search.search(terms)).toEqual([]);
      const result = await search.searchWithStatus(terms, undefined, {preferDocuments: true});
      expect(result.hits.map(hit => hit.name).sort()).toEqual([named, cataloged].sort());
      expect(result.hits.find(hit => hit.name === cataloged)?.reasons).toContain('标题：Silt Indices');
      expect(result.hits.find(hit => hit.name === named)?.reasons).toContain('文件名词形匹配：silt matrix → silt matrices');
      expect(summarizeFileEvidence(result.hits, terms).clues.map(({titlePhrase, snippetPhrase, indexOnly}) =>
        [titlePhrase, snippetPhrase, indexOnly])).toEqual([[1, 0, 0], [1, 0, 0]]);
    } finally {await rm(root, {recursive: true, force: true});}
  }, 45_000,
);

it.skipIf(process.platform==='win32')(
  'locates accented filenames, literal wildcards and Chinese/English content in the built-in Spotlight index', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'Butler-search-synthetic-')));
    try {
      const name = 'Résumé – 星云*?\n2025.txt';
      const body = '档案：奇异独角兽。These are Aurora luminous notes.';
      await writeFile(join(root, name), body);
      await writeFile(join(root, 'Resume – 星云XY\n2025.txt'), 'Other synthetic file.');
      const symbolName = 'paper 🏮.txt';
      await writeFile(join(root, symbolName), 'Neutral synthetic text.');
      await writeFile(join(root, 'paper.txt'), 'Neutral synthetic text.');
      const pdfName = 'specimen-73.pdf';
      await writeFile(join(root, pdfName), minimalPdf(['opal diffraction in visible light']));
      const literalPdf = 'specimen-15.pdf';
      await writeFile(join(root, literalPdf), minimalPdf(['Common summary.', 'Mason-River rule']));
      await writeFile(join(root, 'specimen-16.pdf'), minimalPdf(['Mason River rule']));
      await writeFile(join(root, 'near-miss.txt'), 'Antiopal interdiffraction are synthetic compound words.');
      const search = createSpotlightSearch({roots: [root]});
      expect(await search.search(['Resume'])).toHaveLength(2);
      expect(await search.search(['独角兽'])).toHaveLength(1);
      expect(await search.search(['diffraction'])).toHaveLength(1);
      expect(await search.search(['paper'])).toHaveLength(2);
      const [hit, ...others] = await search.search(['Resume — 星云*?']);
      expect(others).toEqual([]);
      expect(hit.name.normalize('NFC')).toBe(name);
      expect((await search.detail(hit.id)).chunks).toContainEqual({label: '文件正文', text: body});
      const english = await search.search(['Aurora luminous']);
      expect(english.map(h => h.snippet)).toEqual([body]);
      expect((await search.search(['🏮'])).map(h => h.name)).toEqual([symbolName]);
      expect((await search.search(['*?'])).map(h => h.name.normalize('NFC'))).toEqual([name]);
      const plan = ['opal diffraction', 'gemstone interference'];
      const ranked = rankFileSearchHits('宝石的变彩现象', plan, [await search.search(plan)]);
      expect(ranked.map(h => [h.name, h.snippet, h.reasons])).toEqual([
        [pdfName, '', ['Spotlight 正文索引命中：opal', 'Spotlight 正文索引命中：diffraction']],
      ]);
      expect(await search.search(['diffraction opal'])).toHaveLength(1);
      const translated = await search.searchWithStatus(['宝石的变彩现象', 'opal diffraction', 'diffraction'], undefined, {preferDocuments: true});
      expect(translated.hits.map(hit => hit.name)).toContain(pdfName);
      expect(await search.search(['opal*diffraction'])).toEqual([]);
      const literal = await search.searchWithStatus(['Mason-River rule'], undefined, {preferDocuments: true, verifyPhrases: true});
      expect(literal.hits.map(hit => [hit.name, hit.snippet])).toEqual([[literalPdf, 'Mason-River rule']]);
    } finally {await rm(root, {recursive: true, force: true});}
  }, 45_000,
);
