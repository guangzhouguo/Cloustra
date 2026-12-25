import {expect,it,vi} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
const files=['codex-rs/core/src/tools/registry.rs','codex-rs/core/src/tools/orchestrator.rs','codex-rs/core/src/unified_exec/process_manager.rs','codex-rs/Cargo.lock'];
vi.mock('node:child_process',()=>({execFileSync:vi.fn((_cmd,args)=>args.includes('rev-parse')?'4f093f2748667f3b0e6a07e3d4055121cbd3ce64':args.includes('status')?'':files.join('\0'))}));
it('builds the native body without modifying original tool dispatch or retaining stale gate modules',async()=>{
 // @ts-expect-error build script is JavaScript
 const {prepareBrainBody}=await import('../scripts/prepare-brain-body.mjs');
 const root=mkdtempSync(join(tmpdir(),'body-preparation-')),source=join(root,'source'),out=join(root,'output');
 try{
  for(const file of files){mkdirSync(dirname(join(source,file)),{recursive:true});writeFileSync(join(source,file),'original native '+file);}
  const stale=join(out,'codex-rs/core/src/tools/cloustra_source_guard.rs');mkdirSync(dirname(stale),{recursive:true});writeFileSync(stale,'old gate');
  prepareBrainBody(root,source,out);
  for(const file of files)expect(readFileSync(join(out,file),'utf8')).toBe(readFileSync(join(source,file),'utf8'));
  expect(existsSync(stale)).toBe(false);
 }finally{rmSync(root,{recursive:true,force:true});}
});
