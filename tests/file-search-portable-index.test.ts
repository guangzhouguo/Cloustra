import {chmod,link,mkdir,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {join,win32} from 'node:path';
import {tmpdir} from 'node:os';
import {describe,expect,it} from 'vitest';
import {createBuiltinIndex} from '../src/server/file-search-builtin-index.js';
import {fileSearchFsFlags,safeSearchPathSyntax,sameSearchPath,unsafeSearchFileName,windowsSearchFlags,windowsSearchPathFlags,withinSearchRoot} from '../src/server/file-search-fs-safety.js';

const signal=new AbortController().signal;
const find=(root:string,word:string)=>['-0','-onlyin',root,'-literal','kMDItemFSName == "*'+word+'*"cd'];
const list=(s:string)=>s.split('\0').filter(Boolean);
const metadata=(file:string)=>['-plist','-','-name','kMDItemFSInvisible','-name','kMDItemContentTypeTree',file];
async function fixture(work:(root:string,parent:string,index:ReturnType<typeof createBuiltinIndex>)=>Promise<void>) {
  const parent=await realpath(await mkdtemp(join(tmpdir(),'butler-portable-index-'))),root=join(parent,'Files');
  await mkdir(root);
  const index=createBuiltinIndex({roots:[root]});
  try {await work(root,parent,index);} finally {index.close();await rm(parent,{recursive:true,force:true});}
}

describe('portable local file scope',()=>{
  it('accepts local paths, private glyphs and normal scientific punctuation on the relevant platforms',()=>{
    const privateName='签字-\ue000-α′ (A + B)[1].pdf';
    expect(safeSearchPathSyntax('D:\\研究\\'+privateName,'win32')).toBe(true);
    expect(safeSearchPathSyntax('c:/Data/'+privateName,'win32')).toBe(true);
    expect(safeSearchPathSyntax('/tmp/实验: 科学? '+privateName,'linux')).toBe(true);
    expect(safeSearchPathSyntax('/tmp/实验: 科学? '+privateName,'darwin')).toBe(true);
    for(const platform of ['linux','darwin','win32'] as const) expect(unsafeSearchFileName(privateName,platform)).toBe(false);
    expect(unsafeSearchFileName('report.exe.pdf','win32')).toBe(false);
  });
  it('rejects DOS devices, namespaces, UNC paths, streams and ambiguous Win32 components',()=>{
    for(const path of [
      'K:/unsupported-drive-name','c:relative.txt','\\\\server\\share\\report.pdf','\\\\?\\C:\\Root\\x','\\\\.\\pipe\\x',
      'D:\\files\\paper.pdf:stream','D:\\files\\x.','D:\\files\\x ','D:\\..\\file',
      'D:\\files\\Nul.txt','D:\\files\\cOm¹.log','D:\\files\\LPT3','D:\\files\\PRN .txt',
      'D:\\files\\item*','D:\\files\\C:\\other','D:\\files\\CONOUT$.log',
    ]) expect(safeSearchPathSyntax(path,'win32')).toBe(false);
    for(const suffix of ['lnk','url','search-ms','PS1','cmd','hta','scr','cpl','settingcontent-ms','msix'])
      expect(unsafeSearchFileName('scan.jpg.'+suffix,'win32')).toBe(true);
    expect(unsafeSearchFileName('study.desktop','linux')).toBe(true);
    expect(unsafeSearchFileName('study.desktop','darwin')).toBe(false);
    expect(unsafeSearchFileName('study.webloc','darwin')).toBe(true);
  });
  it('compares canonical scope boundaries without city-name prefixes, case folding Linux or conflating distinct Unicode filenames',()=>{
    expect(withinSearchRoot('C:\\Notes','c:/Notes/one.txt','win32')).toBe(true);
    expect(sameSearchPath('c:/Notes/File','C:\\Notes\\File','win32')).toBe(true);
    expect(withinSearchRoot('C:\\Notes','c:/Notes Other/one.txt','win32')).toBe(false);
    expect(withinSearchRoot('C:\\Notes','D:/Notes/one.txt','win32')).toBe(false);
    expect(withinSearchRoot('/tmp/Alpha','/tmp/alpha/x','linux')).toBe(false);
    expect(sameSearchPath('/tmp/é','/tmp/e\u0301','linux')).toBe(false);
    expect(sameSearchPath('/tmp/é','/tmp/e\u0301','darwin')).toBe(true);
  });
  it('interprets hidden, system, reparse and offline flags and does not infer offline status from ordinary sparse or pinned flags',()=>{
    expect(windowsSearchFlags(2|4).hidden).toBe(true);
    expect(windowsSearchFlags(0x400).alias).toBe(true);
    for(const flags of [0x1000,0x40000,0x400000]) expect(windowsSearchFlags(flags).dataless).toBe(true);
    expect(windowsSearchFlags(0x80000|0x100000|0x200|0x800)).toEqual({hidden:false,alias:false,bundle:false,dataless:false});
    expect(()=>windowsSearchFlags(0xffffffff)).toThrow();
  });
  it('stops Windows filesystem probes before mapped drives, junctions, offline folders or hidden folders within scope',async()=>{
    const scope=win32.normalize('C:/Users/A/Samples'),group=win32.join(scope,'group'),target=win32.join(group,'file.txt');
    let probes:string[]=[];
    await expect(windowsSearchPathFlags(target,signal,async path=>{probes.push(path);return 4;},scope)).rejects.toBeTruthy();
    expect(probes).toEqual(['C:\\']);
    for(const bit of [0x400,0x1000,0x2,0x4]) {
      probes=[];
      const flags=await windowsSearchPathFlags(target,signal,async (path,drive)=>{
        probes.push(path);return drive?3:path===group?bit:0x10;
      },scope);
      expect(flags.alias||flags.dataless||flags.hidden).toBe(true);
      expect(probes.at(-1)).toBe(group);
      expect(probes).not.toContain(target);
    }
    // An explicitly approved directory beneath a hidden ancestor is still usable.
    const ordinary=await windowsSearchPathFlags(target,signal,async (path,drive)=>
      drive?3:path===win32.dirname(scope)?2:0x10,scope);
    expect(ordinary.hidden).toBe(false);
  });
  it('detects a real local file containing private glyphs while excluding hard links, link redirects and self-hidden files',async()=>{
    await fixture(async(root,parent,index)=>{
      const ok=join(root,'matching-\ue000-α′.txt'),masked=join(root,'.matching-hidden.txt');
      const remote=join(parent,'outside'),outsideFile=join(remote,'matching-private.txt');await mkdir(remote);
      await Promise.all([writeFile(ok,'sample'),writeFile(masked,'hidden'),writeFile(outsideFile,'private')]);
      await link(outsideFile,join(root,'matching-link.txt'));
      await symlink(remote,join(root,'redirect'),process.platform==='win32'?'junction':'dir');
      expect(list(await index.run('find',find(root,'matching')))).toEqual([ok]);
      await expect(index.run('metadata',metadata(join(root,'redirect','matching-private.txt')))).rejects.toBeTruthy();
    });
  });
  it.skipIf(process.platform==='win32')('excludes a real executable with a misleading filename, and rechecks the file after permission changes',async()=>{
    await fixture(async(root,_parent,index)=>{
      const target=join(root,'sample.txt');await writeFile(target,'ordinary content');
      expect(list(await index.run('find',find(root,'sample')))).toEqual([target]);
      await chmod(target,0o700);
      expect(await index.run('metadata',metadata(target))).toContain('public.executable');
      expect(list(await index.run('find',find(root,'sample'),undefined,{partial(){}}))).toEqual([]);
    });
  });
  it.skipIf(process.platform!=='win32')('reads real Windows hidden/system attributes and blocks a junction before searching it',async()=>{
    await fixture(async(root,parent,index)=>{
      const ordinary=join(root,'ordinary.txt'),hidden=join(root,'hidden.txt'),external=join(parent,'elsewhere');
      await mkdir(external);await Promise.all([writeFile(ordinary,'visible'),writeFile(hidden,'hidden')]);
      const {load}=await import('koffi'),set=load('kernel32.dll').func('__stdcall','SetFileAttributesW','int',['str16','uint32']);
      expect(set(win32.toNamespacedPath(hidden),0x2|0x4)).toBeTruthy();
      try {
        expect((await fileSearchFsFlags(hidden,signal)).hidden).toBe(true);
        expect(list(await index.run('find',find(root,'.txt')))).toEqual([ordinary]);
        const junction=join(root,'redirect');await symlink(external,junction,'junction');
        expect((await fileSearchFsFlags(junction,signal)).alias).toBe(true);
        await expect(index.run('find',find(junction,'.txt'))).rejects.toBeTruthy();
      } finally {set(win32.toNamespacedPath(hidden),0x80);}
    });
  });
  it.skipIf(process.platform!=='linux')('preserves Linux-specific filename syntax without starting a metadata subprocess',async()=>{
    await fixture(async(root,_parent,index)=>{
      const target=join(root,'local?:[α].txt');await writeFile(target,'local');
      expect(await fileSearchFsFlags(target,signal)).toEqual({hidden:false,alias:false,bundle:false,dataless:false});
      const sub=join(root,'sub');await mkdir(sub);
      expect(list(await index.run('find',find(root,'local')))).toEqual([target]);
      const nested=join(sub,'newly-created.txt');await writeFile(nested,'new');
      await expect.poll(async()=>list(await index.run('find',find(root,'newly-created'),undefined,{partial(){}})),
        {timeout:2000,interval:30}).toEqual([nested]);
    });
  });
});
