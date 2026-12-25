import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {prepareMacPackages} from '../src/server/mac-document-packages';

const state=vi.hoisted(()=>({home:'',fail:'',downloads:[] as string[],runs:[] as string[]}));
vi.mock('node:os',async original=>({...await original<typeof import('node:os')>(),homedir:()=>state.home}));
vi.mock('node:child_process',()=>({
 execFile(command:string,args:string[],_options:unknown,done:(error?:Error)=>void){
  state.runs.push(command);
  if(command==='/usr/bin/curl'){
   const name=basename(args.at(-1)!);
   state.downloads.push(name);
   if(state.fail==='interrupted')return done(Error('offline'));
   writeFileSync(args[args.indexOf('--output')+1],state.fail==='corrupt'?'corrupt':name);
  }
  done();
 }
}));
const hash=(name:string)=>createHash('sha256').update(name).digest('hex');
const archive='cpython-3.12.15.tar.gz';
const spec={archive,sha256:hash(archive),wheels:Object.fromEntries(['pillow.whl','pymupdf.whl'].map(name=>['https://files.pythonhosted.org/packages/ab/12/'+name,hash(name)]))};
const run=()=>prepareMacPackages(spec,state.home,join(state.home,'stage'));
beforeEach(()=>{
 state.home=mkdtempSync(join(tmpdir(),'document cache '));state.fail='';state.downloads=[];state.runs=[];
});
afterEach(()=>rmSync(state.home,{recursive:true,force:true}));
const unix=it.skipIf(process.platform==='win32');
unix('downloads only missing or damaged packages and leaves healthy inputs alone',async()=>{
 await run();
 expect(state.downloads).toEqual([archive,'pillow.whl','pymupdf.whl']);
 expect(state.runs.at(-1)).toMatch(/python3\.12$/);
 state.downloads=[];
 await run();
 expect(state.downloads).toEqual([]);
 writeFileSync(join(state.home,'.cache/mac-butler-build/python/pillow.whl'),'broken');
 await run();
 expect(state.downloads).toEqual(['pillow.whl']);
});
unix.each(['interrupted','corrupt'])('never extracts or activates an %s response',async mode=>{
 state.fail=mode;
 await expect(run()).rejects.toThrow(/offline|checksum/);
 expect(state.runs).toEqual(['/usr/bin/curl']);
 expect(readdirSync(join(state.home,'.cache/mac-butler-build/python'))).toEqual([]);
 state.fail='';
 await run();
 expect(state.downloads).toEqual([archive,archive,'pillow.whl','pymupdf.whl']);
});
