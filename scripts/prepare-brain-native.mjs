import {mkdirSync,readFileSync,writeFileSync,cpSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
// Peeled commit of the annotated rust-v0.166.0-alpha.6 tag.
const revision='4f093f2748667f3b0e6a07e3d4055121cbd3ce64';
const source=resolve(process.argv[2]??'.local/owner-brain-capability-20261109/codex-source');
const output=resolve(process.argv[3]??'.local/native-brain-build');
const actual=execFileSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
if(actual!==revision)throw Error('Codex native source revision does not match the qualified adapter version.');
if(execFileSync('git',['-C',source,'status','--porcelain','--untracked-files=no'],{encoding:'utf8'}).trim())throw Error('Codex native dependencies have local modifications.');
mkdirSync(output,{recursive:true,mode:0o700});
cpSync(resolve('native/brain-inference/src'),join(output,'src'),{recursive:true});
if(existsSync('native/brain-inference/tests'))cpSync(resolve('native/brain-inference/tests'),join(output,'tests'),{recursive:true});
if(existsSync('native/brain-inference/Cargo.lock'))cpSync(resolve('native/brain-inference/Cargo.lock'),join(output,'Cargo.lock'));
const native=['login','model-provider','http-client','config','features'];
const paths=native.map(name=>`codex-${name} = { path = ${JSON.stringify(join(source,'codex-rs',name))} }`).join('\n');
const manifest=`[package]\nname = "cloustra-native-inference"\nversion = "0.1.0"\nedition = "2024"\n\n[workspace]\n\n[dependencies]\n${paths}\nserde = {version="1", features=["derive"]}\nserde_json = "1"\nsha2 = "0.10"\nhttp = "1"\ntoml = "0.9"\nnative-tls = "=0.2.18"\nrustls = {version="=0.23.46", default-features=false, features=["std"]}\ntokio = {version="1", features=["io-std","io-util","macros","rt-multi-thread","time"]}\n`;
writeFileSync(join(output,'Cargo.toml'),manifest);
// Upstream patches are part of the pinned native dependency ABI.
const upstream=readFileSync(join(source,'codex-rs/Cargo.toml'),'utf8');
// The inference/auth crates do not depend on the TUI or V8 agent runtime.
// Cargo fetches every patch even if unused, including V8's Chromium submodules.
const patches=upstream.slice(upstream.indexOf('[patch.crates-io]')).split('\n').filter(line=>!/^\s*(v8|crossterm)\s*=/.test(line)).join('\n');
if(!patches.startsWith('[patch.crates-io]'))throw Error('Pinned Codex dependency patches missing.');
writeFileSync(join(output,'Cargo.toml'),manifest+'\n'+patches);
console.log(output);
