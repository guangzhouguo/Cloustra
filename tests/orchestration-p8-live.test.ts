import {afterEach,describe,expect,it,vi} from 'vitest';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Boundary tests fail closed if the script tries to start either external surface.
vi.mock('../scripts/orchestration-ui-preview.ts',()=>({
  startOrchestrationPreview:vi.fn(()=>{throw new Error('HTTP must not start in an entry-boundary test');}),
  savePrivateJson:vi.fn(),
}));
vi.mock('playwright-core',()=>({chromium:{launch:vi.fn(()=>{throw new Error('A browser must not launch in an entry-boundary test');})}}));
import {checkP8Claims,checkP8Contribution,runP8Live} from '../scripts/orchestration-p8-live.ts';
import {startOrchestrationPreview,savePrivateJson} from '../scripts/orchestration-ui-preview.ts';
import {chromium} from 'playwright-core';

const directories:string[]=[];
const projectRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
describe('P8 real-run numerical oracle',()=>{
  const report=(value:unknown)=>'```json\n'+JSON.stringify(value)+'\n```';
  it('checks independently calculated profit and the exact fact schema',()=>{
    expect(checkP8Claims(report({revenue:400,cost:270,profit:130}))).toEqual({revenue:400,cost:270,profit:130});
  });
  it.each([
    {revenue:400,cost:0,profit:400},
    {revenue:400,cost:270,profit:140},
    {revenue:'400',cost:270,profit:130},
    {revenue:400,cost:270,profit:130,guessed:true},
  ])('rejects wrong or invented claims %j',value=>{
    expect(()=>checkP8Claims(report(value))).toThrow('P8_CLAIMS_INCORRECT');
  });
  it('rejects absent or competing JSON answers',()=>{
    expect(()=>checkP8Claims('利润130元')).toThrow('P8_CLAIMS_FORMAT');
    const valid=report({revenue:400,cost:270,profit:130});
    expect(()=>checkP8Claims(valid+'\n'+valid)).toThrow('P8_CLAIMS_FORMAT');
  });
  it.each(['400-270=130; 130+270=400', '400−270＝130元；130＋270＝400元。', '４００－２７０＝１３０；２７０＋１３０＝４００'])('accepts the same correct arithmetic with Unicode typography: %s',value=>{
    expect(checkP8Contribution(value)).toBe(true);
  });
  it.each(['400−270＝140；130＋270＝400', '400−270＝130；130＋270＝410', '400−270＝1300；130＋270＝400', '1400−270＝130；130＋270＝400', '400−270＝130', '正确答案为130'])('rejects incorrect or missing independent equations: %s',value=>{
    expect(()=>checkP8Contribution(value)).toThrow('P8_MAIN_ARITHMETIC_INVALID');
  });
});
function fixture(){
  const parent=realpathSync(mkdtempSync(join(tmpdir(),'butler-p8-live-boundary-')));directories.push(parent);
  return {parent,options:{projectRoot,dataDir:join(parent,'new-run'),codexBin:process.execPath}};
}
afterEach(()=>{
  expect(startOrchestrationPreview).not.toHaveBeenCalled();expect(chromium.launch).not.toHaveBeenCalled();expect(savePrivateJson).not.toHaveBeenCalled();
  vi.clearAllMocks();for(const directory of directories.splice(0))rmSync(directory,{recursive:true,force:true});
});

describe('P8 live entry boundaries without HTTP or models',()=>{
  it('rejects an invalid case selector before creating a runtime',async()=>{
    const f=fixture();
    await expect(runP8Live({...f.options,scenario:'missing' as 'adopted'})).rejects.toMatchObject({code:'P8_SCENARIO_INVALID'});
    expect(existsSync(f.options.dataDir)).toBe(false);
  });
  it.each(['projectRoot','dataDir','codexBin'] as const)('requires an absolute %s before writing anything',async field=>{
    const f=fixture();
    await expect(runP8Live({...f.options,[field]:'relative/path'})).rejects.toMatchObject({code:'P8_ABSOLUTE_PATH_REQUIRED'});
    expect(existsSync(f.options.dataDir)).toBe(false);
  });

  it.each([0,-1,0.5,3600001,NaN,Infinity,-Infinity])('rejects unbounded or invalid timeout %s before directory creation',async timeoutMs=>{
    const f=fixture();await expect(runP8Live({...f.options,timeoutMs})).rejects.toMatchObject({code:'P8_TIMEOUT_INVALID'});
    expect(existsSync(f.options.dataDir)).toBe(false);
  });

  it.each(['directory','file'])('never adopts or overwrites an existing output %s',async kind=>{
    const f=fixture();
    if(kind==='directory')mkdirSync(f.options.dataDir,{mode:0o700});else writeFileSync(f.options.dataDir,'existing user bytes',{mode:0o600});
    await expect(runP8Live(f.options)).rejects.toMatchObject({code:'P8_NEW_DIRECTORY_REQUIRED'});
    if(kind==='file')expect(readFileSync(f.options.dataDir,'utf8')).toBe('existing user bytes');
  });

  it.each(['run.json','orchestration.sqlite'])('rejects a fresh descendant of protected %s without touching its bytes',async marker=>{
    const f=fixture(),protectedRoot=join(f.parent,'protected');mkdirSync(protectedRoot,{mode:0o700});
    const path=join(protectedRoot,marker);writeFileSync(path,'immutable existing run fixture',{mode:0o600});
    const dataDir=join(protectedRoot,'nested','new-run');
    await expect(runP8Live({...f.options,dataDir})).rejects.toMatchObject({code:'P8_EXISTING_RUN_REJECTED'});
    expect(readFileSync(path,'utf8')).toBe('immutable existing run fixture');expect(existsSync(join(protectedRoot,'nested'))).toBe(false);
  });

  it('rejects an ancestor symlink without creating files in the redirected directory',async()=>{
    const f=fixture(),destination=join(f.parent,'destination'),link=join(f.parent,'redirect');mkdirSync(destination,{mode:0o700});symlinkSync(destination,link);
    await expect(runP8Live({...f.options,dataDir:join(link,'new-run')})).rejects.toMatchObject({code:'P8_SYMLINK_REJECTED'});
    expect(existsSync(join(destination,'new-run'))).toBe(false);
  });

  it.each([
    {name:'explicit live consent',args:(f:ReturnType<typeof fixture>)=>['--data-dir',f.options.dataDir,'--codex',f.options.codexBin,'--root',projectRoot],code:'P8_LIVE_FLAG_REQUIRED'},
    {name:'required arguments',args:()=>['--live'],code:'P8_ARGUMENTS_REQUIRED'},
    {name:'Codex argument',args:(f:ReturnType<typeof fixture>)=>['--live','--data-dir',f.options.dataDir],code:'P8_ARGUMENTS_REQUIRED'},
    {name:'absolute CLI arguments',args:(f:ReturnType<typeof fixture>)=>['--live','--data-dir',f.options.dataDir,'--codex','relative-codex'],code:'P8_ABSOLUTE_PATH_REQUIRED'},
    {name:'valid scenario',args:(f:ReturnType<typeof fixture>)=>['--live','--data-dir',f.options.dataDir,'--codex',f.options.codexBin,'--scenario','missing'],code:'P8_SCENARIO_INVALID'},
  ])('CLI rejects missing $name before launching any runtime',({args,code})=>{
    const f=fixture();
    // This child only executes rejected CLI inputs; no valid --live invocation is tested.
    const result=spawnSync(process.execPath,['--import','tsx',join(projectRoot,'scripts/orchestration-p8-live.ts'),...args(f)],{
      cwd:projectRoot,env:{...process.env,NODE_NO_WARNINGS:'1'},encoding:'utf8',timeout:5000,maxBuffer:16384,
    });
    expect(result.error).toBeUndefined();expect(result.status).toBe(1);expect(result.stderr.trim()).toBe(code);expect(result.stdout).toBe('');
    expect(existsSync(f.options.dataDir)).toBe(false);
  });
});
