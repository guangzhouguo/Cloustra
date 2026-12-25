import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {link,mkdir,mkdtemp,opendir,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {createBuiltinIndex} from '../src/server/file-search-builtin-index.js';

vi.mock('node:fs/promises', async importOriginal=>{
  const actual=await importOriginal<typeof import('node:fs/promises')>();
  return {...actual,opendir:vi.fn(actual.opendir)};
});
let home:string,root:string,other:string;
const catalogs: ReturnType<typeof createBuiltinIndex>[]=[];
const make=(options:Partial<Parameters<typeof createBuiltinIndex>[0]>={}) => {
  const index=createBuiltinIndex({roots:[root,other],...options});catalogs.push(index);return index;
};
const fsname=(text:string)=>'kMDItemFSName == "*'+text+'*"cd';
const body=(text:string)=>'kMDItemTextContent == "*'+text+'*"cd';
const args=(scopes:string[],term:string,count=false)=>[count?'-count':'-0',...scopes.flatMap(s=>['-onlyin',s]),'-literal',term];
const paths=(out:string)=>out.split('\0').filter(Boolean);
const meta=(path:string)=>['-plist','-','-name','kMDItemTitle','-name','kMDItemContentTypeTree','-name','kMDItemAuthors','-name','kMDItemFSInvisible',path];
beforeEach(async()=>{
  home=await realpath(await mkdtemp(join(tmpdir(),'butler-builtin-index-')));
  root=join(home,'Files');other=join(home,'Other');await Promise.all([mkdir(root),mkdir(other)]);
  vi.mocked(opendir).mockClear();
});
afterEach(async()=>{for(const index of catalogs.splice(0))index.close();await rm(home,{recursive:true,force:true});});

describe('application-owned bounded filesystem index',()=>{
  it('streams filenames from each approved root, deduplicates overlapping scopes and counts folders and images',async()=>{
    const dir=join(root,'研究员');await mkdir(dir);
    const a=join(dir,'Alpha [17] <本>.txt'),b=join(other,'Alpha.jpeg');
    await Promise.all([writeFile(a,'a'),writeFile(b,'stub used only for the extension index')]);
    const index=make(),stream=vi.fn();
    expect(paths(await index.run('find',args([root,dir,other],fsname('ALPHA')),undefined,{path:stream})).sort()).toEqual([a,b].sort());
    expect(stream.mock.calls.flat()).toHaveLength(2);
    expect(await index.run('find',args([root,other],'kMDItemContentTypeTree == "public.folder"',true))).toBe('1');
    expect(await index.run('find',args([root,other],'kMDItemContentTypeTree == "public.image"',true))).toBe('1');
    expect(paths(await index.run('find',args([root],fsname('[17] <本>'))))).toEqual([a]);
    // No query in an inner scope can see its parent or another approved root.
    expect(paths(await index.run('find',args([dir],fsname('ALPHA'))))).toEqual([a]);
  });
  it('supplies type metadata before a scan, confirms content magic and finds real text and escaped metacharacters',async()=>{
    const text=join(root,'plain.md'),falsePdf=join(root,'false.pdf');
    await Promise.all([writeFile(text,'Unrelated title\nAster & Ω notes'),writeFile(falsePdf,'#!/bin/sh\nexit 0\n')]);
    const index=make();
    expect(await index.run('metadata',meta(root))).toContain('public.folder');
    expect(await index.run('metadata',meta(text))).toContain('public.text');
    expect(await index.run('metadata',meta(falsePdf))).not.toContain('com.adobe.pdf');
    expect(paths(await index.run('find',args([root],body('Aster & Ω')),undefined,{partial(){}}))).toEqual([text]);
    expect(await index.run('find',args([root],fsname('missing')))).toBe('');
  });
  it('shares one ongoing directory enumeration and preserves other readers if the streaming caller aborts',async()=>{
    const a=join(root,'A'),b=join(root,'B');await Promise.all([mkdir(a),mkdir(b)]);
    await Promise.all([writeFile(join(root,'top.txt'),'top'),writeFile(join(a,'a.txt'),'a'),writeFile(join(b,'b.txt'),'b')]);
    const index=make(),cancel=new AbortController();
    const first=index.run('find',args([root],fsname('.txt')),cancel.signal,{path(){cancel.abort();}});
    const second=index.run('find',args([root],fsname('.txt')));
    await expect(first).rejects.toMatchObject({name:'AbortError'});
    expect(paths(await second)).toHaveLength(3);
    expect(vi.mocked(opendir).mock.calls.filter(([p])=>p===root)).toHaveLength(1);
    expect(paths(await index.run('find',args([root],fsname('.txt'))))).toHaveLength(3);
    expect(vi.mocked(opendir).mock.calls.filter(([p])=>p===root)).toHaveLength(1);
  });
  it('updates root names, refreshes file contents by version and invalidates nested directory names',async()=>{
    const dir=join(root,'deep'),one=join(dir,'old.txt'),two=join(dir,'new.txt');await mkdir(dir);await writeFile(one,'first version');
    const index=make({ttlMs:40});
    expect(paths(await index.run('find',args([root],body('first version'))))).toEqual([one]);
    await writeFile(one,'second distinct version');index.invalidate(one);
    expect(paths(await index.run('find',args([root],body('second distinct'))))).toEqual([one]);
    expect(paths(await index.run('find',args([root],body('first version'))))).toEqual([]);
    await rename(one,two);index.invalidate(dir);
    expect(paths(await index.run('find',args([root],fsname('new.txt'))))).toEqual([two]);
    await writeFile(join(root,'root.txt'),'x');
    expect(paths(await index.run('find',args([root],fsname('root.txt'))))).toEqual([join(root,'root.txt')]);
  });
  it('reports incomplete scans even with zero matches and shares time between wide sibling directories',async()=>{
    const big=join(root,'aaa'),small=join(root,'bbb');await Promise.all([mkdir(big),mkdir(small)]);
    await Promise.all([...Array.from({length:70},(_,i)=>writeFile(join(big,'item-'+i+'.jpg'),'x')),writeFile(join(small,'needle.txt'),'x')]);
    const index=make({maxEntries:26}),partial=vi.fn();
    expect(paths(await index.run('find',args([root],fsname('needle')),undefined,{partial}))).toEqual([join(small,'needle.txt')]);
    expect(partial).toHaveBeenCalledWith('limit');
    await expect(index.run('find',args([root],fsname('zero'),true))).rejects.toMatchObject({code:'EBUTLERPARTIAL'});
    expect(await index.run('find',args([root],fsname('zero'),true),undefined,{partial})).toBe('0');
  });
  it('signals incomplete body coverage separately and preserves filename results from the same root',async()=>{
    await Promise.all(['first.txt','second.txt','match.txt'].map(name=>writeFile(join(root,name),'valuable text')));
    const index=make({maxContentFiles:1}),partial=vi.fn();
    const hits=paths(await index.run('find',args([root],fsname('match.txt')+' || '+body('no such text')),undefined,{partial}));
    expect(hits).toEqual([join(root,'match.txt')]);expect(partial).toHaveBeenCalledWith('content');
  });
  it('excludes symlinks, hard links, hidden files, app packages and generated dependencies before opening content',async()=>{
    const outside=join(home,'outside'),inside=join(root,'container.custom');await mkdir(outside);await mkdir(inside);
    await mkdir(join(inside,'Contents'));await writeFile(join(inside,'Contents','Info.plist'),'fixture');
    const hidden=join(root,'.hidden.txt'),linked=join(root,'hard.txt'),outsideFile=join(outside,'private.txt');
    await Promise.all([writeFile(hidden,'classified'),writeFile(outsideFile,'classified'),writeFile(join(inside,'private.txt'),'classified')]);
    await link(outsideFile,linked);await symlink(outside,join(root,'alias'),'dir');
    await mkdir(join(root,'node_modules'));await writeFile(join(root,'node_modules','private.txt'),'classified');
    const index=make(),partial=vi.fn();
    expect(paths(await index.run('find',args([root],body('classified')),undefined,{partial}))).toEqual([]);
    for (const path of [outsideFile,hidden,linked,join(root,'alias','private.txt'),join(inside,'private.txt')])
      await expect(index.run('metadata',meta(path))).rejects.toBeTruthy();
    await expect(index.run('find',args([outside],fsname('private')))).rejects.toMatchObject({code:'EACCES'});
    expect(partial).toHaveBeenCalledWith('scan');
  });
  it.skipIf(process.platform!=='darwin')('consults filesystem hidden flags and FinderInfo aliases independently of extensions',async()=>{
    const hidden=join(root,'invisible.txt'),alias=join(root,'disguised.txt');
    await Promise.all([writeFile(hidden,'private data'),writeFile(alias,'private data')]);
    execFileSync('/usr/bin/chflags',['hidden',hidden]);
    const finder=Buffer.alloc(32);finder.writeUInt16BE(0x8000,8);
    execFileSync('/usr/bin/xattr',['-wx','com.apple.FinderInfo',finder.toString('hex'),alias]);
    const index=make();
    expect(await index.run('metadata',meta(alias))).toContain('com.apple.alias-file');
    expect(await index.run('metadata',meta(hidden))).toContain('<true/>');
    expect(paths(await index.run('find',args([root],fsname('.txt'))))).toEqual([]);
  });
  it('rejects unscoped, invalid or pre-cancelled operations',async()=>{
    const index=make();await expect(index.run('find',['-0','-literal',fsname('a')])).rejects.toThrow();
    await expect(index.run('find',args([root],'kMDItemBogus == "x"'))).rejects.toThrow();
    await expect(index.run('find',args([root],fsname('a')),AbortSignal.abort())).rejects.toMatchObject({name:'AbortError'});
    expect(vi.mocked(opendir)).not.toHaveBeenCalled();
  });
});
