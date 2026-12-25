import {execFileSync} from 'node:child_process';
import {cpSync,rmSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const bodyRevision='4f093f2748667f3b0e6a07e3d4055121cbd3ce64';
export const v8Revision='350c5a859a9b3c84ab8701b3ad51e3b7699b30c0';
// A separate build tree preserves the pristine dependency source used by the
// head's inference-only component. No runtime, credentials or user config is copied.
export function prepareBrainBody(root,source,output){
 const git=args=>execFileSync('git',['-C',source,...args],{encoding:'utf8'}).trim();
 if(git(['rev-parse','HEAD'])!==bodyRevision||git(['status','--porcelain','--untracked-files=no']))throw Error('Owner body requires the pristine pinned native source.');
 mkdirSync(output,{recursive:true,mode:0o700});
 // Read checked-out build inputs only. `git archive` on a partial clone can
 // unexpectedly fetch unrelated repository assets from its promisor remote.
 const files=execFileSync('git',['-C',source,'ls-files','-z','--','codex-rs','LICENSE','NOTICE','README.md','package.json','rust-toolchain.toml'],{encoding:'utf8'}).split('\0').filter(Boolean);
 for(const name of files){const target=join(output,name);mkdirSync(dirname(target),{recursive:true});cpSync(join(source,name),target,{verbatimSymlinks:true});}
 // Preserve upstream approval, sandbox and cancellation without an extra
 // account/device/task authorization request around every tool operation.
 for(const name of ['cloustra_source_guard.rs','cloustra_source_stop.rs'])
  rmSync(join(output,'codex-rs/core/src/tools',name),{force:true});
 // Upstream's normal build downloads its prebuilt V8 library. A pinned local
 // Rust wrapper avoids Cargo fetching unused Chromium C++ submodule histories.
 // Both the wrapper commit and the only lockfile source change are checked.
 const v8Source=process.env.CLOUSTRA_PINNED_V8_SOURCE;
 if(v8Source){
  const v8Git=args=>execFileSync('git',['-C',v8Source,...args],{encoding:'utf8'}).trim();
  if(v8Git(['rev-parse','HEAD'])!==v8Revision||v8Git(['diff','--ignore-submodules=all','--name-only','HEAD']))throw Error('V8 wrapper must match the pinned upstream commit.');
  const v8Target=join(output,'pinned-v8');mkdirSync(v8Target,{recursive:true});
  execFileSync('tar',['-x','-C',v8Target],{input:execFileSync('git',['-C',v8Source,'archive',v8Revision],{maxBuffer:128*1024*1024})});
  const manifest=join(output,'codex-rs/Cargo.toml'),line=`v8 = { git = "https://github.com/seanh-oai/rusty_v8.git", rev = "${v8Revision}" }`,text=readFileSync(manifest,'utf8');
  if(text.split(line).length!==2)throw Error('Pinned V8 dependency declaration changed.');
  writeFileSync(manifest,text.replace(line,'v8 = { path = "../pinned-v8" }'));
  const lock=join(output,'codex-rs/Cargo.lock'),lockText=readFileSync(lock,'utf8'),sourceLine=`source = "git+https://github.com/seanh-oai/rusty_v8.git?rev=${v8Revision}#${v8Revision}"\n`;
  if(lockText.split(sourceLine).length!==2)throw Error('Pinned V8 lock entry changed.');
  writeFileSync(lock,lockText.replace(sourceLine,''));
 }
 // The upstream release tag updates workspace.package.version but retains
 // 0.0.0 for local workspace entries in Cargo.lock. Normalize those entries
 // only; registry/git versions, checksums and dependency edges stay pinned.
 const lockPath=join(output,'codex-rs/Cargo.lock');
 writeFileSync(lockPath,readFileSync(lockPath,'utf8').replace(/\[\[package\]\][\s\S]*?(?=\n\[\[package\]\]|$)/g,entry=>/^source =/m.test(entry)?entry:entry.replace('version = "0.0.0"','version = "0.166.0-alpha.6"')));
 return output;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const root=dirname(dirname(fileURLToPath(import.meta.url)));
 console.log(prepareBrainBody(root,resolve(process.argv[2]??join(root,'.local/owner-brain-capability-20261109/codex-source')),resolve(process.argv[3]??join(root,'.local/native-brain-body'))));
}
