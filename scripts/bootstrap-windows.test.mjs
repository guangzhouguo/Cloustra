import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {ensureWindowsDocuments,pythonSHA256} from './bootstrap-windows.mjs';

vi.mock('node:child_process',()=>({spawnSync:vi.fn()}));
vi.mock('node:crypto',()=>({createHash:()=>({update:bytes=>({digest:()=>bytes.toString()})})}));
const {platform,arch}=process;
let project,runtime;
beforeEach(()=>{
 project=mkdtempSync(join(tmpdir(),'Windows 文档 '));
 runtime=join(project,'.local/windows-python');
 Object.defineProperties(process,{platform:{value:'win32'},arch:{value:'x64'}});
 vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({urls:[{filename:'pip-1.whl',url:'https://example.invalid/pip-1.whl',digests:{sha256:'pip'}}]})})));
 spawnSync.mockImplementation((command,args)=>{
  if(command==='curl.exe')writeFileSync(args.at(-2),args.at(-1).endsWith('.zip')?pythonSHA256:'pip');
  else if(command==='tar.exe')writeFileSync(join(args.at(-1),'python.exe'),'new');
  else if(basename(command)==='python.exe')return {status:readFileSync(command,'utf8')==='new'?0:1};
  else throw Error('Unexpected build subprocess: '+command);
  return {status:0};
 });
});
afterEach(()=>{
 Object.defineProperties(process,{platform:{value:platform},arch:{value:arch}});
 vi.unstubAllGlobals();vi.resetAllMocks();rmSync(project,{recursive:true,force:true});
});

it('prepares isolated document tools without SSH or test packages and reuses them offline',async()=>{
 expect(await ensureWindowsDocuments({project})).toBe(runtime);
 const install=spawnSync.mock.calls.find(([,args])=>args.includes('install'))[1];
 expect(install).toContain('PyMuPDF==1.28.2');
 expect(install).toContain('Pillow==12.3.0');
 expect(install).not.toContain('-r');
 const stagedCheck=spawnSync.mock.calls.at(-1)[1];
 expect(stagedCheck).toEqual(['-I','-B','-c',expect.stringContaining('d.tobytes()')]);
 expect(stagedCheck[3]).toContain('Image.new');
 expect(stagedCheck[3]).toContain('importlib.metadata.version');
 spawnSync.mockClear();fetch.mockClear();
 await ensureWindowsDocuments({project});
 expect(fetch).not.toHaveBeenCalled();
 expect(spawnSync).toHaveBeenCalledTimes(1);
 expect(spawnSync).toHaveBeenCalledWith(join(runtime,'python.exe'),stagedCheck,expect.anything());
});
it('replaces an unusable runtime only after the staged probe succeeds',async()=>{
 mkdirSync(runtime,{recursive:true});
 writeFileSync(join(runtime,'python.exe'),'old');
 const run=spawnSync.getMockImplementation();
 spawnSync.mockImplementation((cmd,args)=>args.at(-1).includes('d.tobytes()')?{status:1}:run(cmd,args));
 await expect(ensureWindowsDocuments({project})).rejects.toThrow(/setup failed/);
 expect(readFileSync(join(runtime,'python.exe'),'utf8')).toBe('old');
 expect(readdirSync(join(project,'.local')).filter(name=>name.includes('stage'))).toEqual([]);
 spawnSync.mockImplementation(run);
 await ensureWindowsDocuments({project});
 expect(readFileSync(join(runtime,'python.exe'),'utf8')).toBe('new');
});
it('does not unpack a corrupt Python archive',async()=>{
 spawnSync.mockImplementation((cmd,args)=>{writeFileSync(args.at(-2),'corrupt');return {status:0};});
 await expect(ensureWindowsDocuments({project})).rejects.toThrow(/checksum mismatch/);
 expect(existsSync(runtime)).toBe(false);
 expect(fetch).not.toHaveBeenCalled();
});
it('does not let a pip metadata filename write outside the build cache',async()=>{
 fetch.mockResolvedValueOnce({ok:true,json:async()=>({urls:[{filename:'../escaped.whl'}]})});
 await expect(ensureWindowsDocuments({project})).rejects.toThrow(/pip wheel missing/);
 expect(existsSync(join(project,'.local/escaped.whl'))).toBe(false);
});
