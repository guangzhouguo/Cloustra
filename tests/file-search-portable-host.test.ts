import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,expect,it,vi} from 'vitest';
import {defaultSearchFolders,dispatchSearchAction,isContentSearchFolder,supportedSearchHost} from '../src/server/file-search-host.js';

describe('portable file search folders',() => {
  it('supports the three desktop hosts and uses only the usual macOS document locations',() => {
    expect(['darwin','win32','linux','aix'].map(p => supportedSearchHost(p as NodeJS.Platform))).toEqual([true,true,true,false]);
    expect(defaultSearchFolders({platform:'darwin',home:'/Users/fixture'}).map(f => f.path)).toEqual([
      '/Users/fixture/Documents','/Users/fixture/Downloads','/Users/fixture/Desktop',
    ]);
  });

  it.skipIf(process.platform === 'win32')('reads localized XDG directories and skips disabled or overbroad roots',async () => {
    const config = await mkdtemp(join(tmpdir(),'butler-xdg-'));
    try {
      const home = '/home/synthetic';
      await writeFile(join(config,'user-dirs.dirs'),[
        'XDG_DOCUMENTS_DIR="$HOME/研究资料"', 'XDG_DOWNLOAD_DIR="/mnt/local-space/下载文件"',
        'XDG_DESKTOP_DIR="$HOME"', '',
      ].join('\n'));
      const folders = () => defaultSearchFolders({platform:'linux',configHome:config,home});
      expect(folders()).toEqual([{key:'documents',path:home+'/研究资料'},{key:'downloads',path:'/mnt/local-space/下载文件'}]);
      await writeFile(join(config,'user-dirs.dirs'),[
        'XDG_DOCUMENTS_DIR="/home"', 'XDG_DOWNLOAD_DIR="/tmp/$(some-command)"', 'XDG_DESKTOP_DIR="/"',
      ].join('\n'));
      expect(folders()).toEqual([]);
    } finally {await rm(config,{recursive:true,force:true});}
  });

  it('uses redirected local Windows Known Folders, excludes remote paths, and deduplicates',() => {
    const home = 'C:\\Users\\Fixture';
    const paths = {documents:'D:\\资料',downloads:'\\\\network\\share\\downloads',desktop:'D:/资料'};
    const folders = () => defaultSearchFolders({platform:'win32',home,knownFolder:key => paths[key]});
    expect(folders()).toEqual([{key:'documents',path:'D:\\资料'}]);
    Object.assign(paths,{documents:'D:\\',downloads:'C:\\Users',desktop:'C:relative'});
    expect(folders()).toEqual([]);
  });

  it('excludes account and volume names from directory evidence',() => {
    const root='C:\\Users\\Fixture';
    expect(isContentSearchFolder(root,'win32',root)).toBe(false);
    expect(isContentSearchFolder('D:\\Users\\Alias','win32',root)).toBe(false);
    expect(isContentSearchFolder(root+'\\资料','win32',root)).toBe(true);
    expect(isContentSearchFolder('/Volumes/Fixture','darwin','/Users/Fixture')).toBe(false);
    expect(isContentSearchFolder('/x','linux','/x/fixture')).toBe(false);
  });
});

describe('explicit local desktop actions',() => {
  const signal = new AbortController().signal;
  it('sends macOS file names as one literal argument',async () => {
    const path = "/tmp/资料 1' $(example).pdf", command = vi.fn(async () => {});
    await dispatchSearchAction('reveal',path,signal,{platform:'darwin',command});
    expect(command).toHaveBeenCalledWith('/usr/bin/open',['-R',path],signal);
    await dispatchSearchAction('open',path,signal,{platform:'darwin',command});
    expect(command).toHaveBeenCalledWith('/usr/bin/open',[path],signal);
  });

  it('passes only an encoded URI to FileManager1 and falls back to the containing directory',async () => {
    const path = "/tmp/资料/a' b.pdf";
    const command = vi.fn(async (_cmd:string,_args:string[],_stop:AbortSignal) => {});
    await dispatchSearchAction('reveal',path,signal,{platform:'linux',command});
    const [binary,args] = command.mock.calls[0];
    expect(binary).toBe('/usr/bin/gdbus');
    expect(args.slice(-3)).toEqual(['org.freedesktop.FileManager1.ShowItems',"['file:///tmp/%E8%B5%84%E6%96%99/a%27%20b.pdf']",'']);
    command.mockRejectedValueOnce(new Error('FileManager1 unavailable'));
    await dispatchSearchAction('reveal',path,signal,{platform:'linux',command});
    expect(command).toHaveBeenLastCalledWith('/usr/bin/xdg-open',['/tmp/资料'],signal);
    await dispatchSearchAction('open',path,signal,{platform:'linux',command});
    expect(command).toHaveBeenLastCalledWith('/usr/bin/xdg-open',[path],signal);
  });

  it('cancellation prevents launching a fallback application',async () => {
    const controller = new AbortController();
    const command = vi.fn(async () => {controller.abort();throw new Error('cancelled');});
    await expect(dispatchSearchAction('reveal','/tmp/fixture.txt',controller.signal,{platform:'linux',command})).rejects.toThrow();
    expect(command).toHaveBeenCalledTimes(1);
  });

  it('dispatches Windows local paths without command-line parsing',async () => {
    const path = 'C:\\资料\\第一版 & 50%完成.pdf', windows = vi.fn();
    for (const action of ['open','reveal'] as const) {
      await dispatchSearchAction(action,path,signal,{platform:'win32',windows});
      expect(windows).toHaveBeenCalledWith(action,path);
    }
    windows.mockClear();
    for (const value of ['C:relative.txt','\\\\server\\share\\file.txt','C:\\docs\\NUL.txt','C:\\docs\\file.txt:stream','C:\\docs\\link.lnk','C:\\docs\\run.cmd'])
      await expect(dispatchSearchAction('reveal',value,signal,{platform:'win32',windows})).rejects.toMatchObject({status:403});
    expect(windows).not.toHaveBeenCalled();
  });

  it('blocks Linux desktop launchers even before spawning the opener',async () => {
    const command = vi.fn(async () => {});
    await expect(dispatchSearchAction('open','/tmp/fixture.desktop',signal,{platform:'linux',command})).rejects.toMatchObject({status:403});
    expect(command).not.toHaveBeenCalled();
  });
});
