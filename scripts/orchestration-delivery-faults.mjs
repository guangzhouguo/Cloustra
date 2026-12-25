/** Offline fault verifier using an actual reviewed product result; no model calls. */
import {mkdirSync,readFileSync,writeFileSync,existsSync,lstatSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {importDelivery} from './orchestration-delivery.mjs';
import {validateDelivery} from './lib/code-delivery-receipt.mjs';
const args=process.argv.slice(2),options={};
for(let i=0;i<args.length;i+=2){assert(['--manifest','--detail','--out'].includes(args[i])&&args[i+1]&&!Object.hasOwn(options,args[i]));options[args[i]]=args[i+1];}
assert.equal(Object.keys(options).length,3);
function load(path){const s=lstatSync(path);assert(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077)&&s.size<=4*1024*1024);return JSON.parse(readFileSync(path,'utf8'));}
const original=load(resolve(options['--manifest'])),detail=load(resolve(options['--detail']));
const files=validateDelivery(detail,{profileId:original.profileId,baseline:original.baseline,paths:original.paths});
assert(files.every(f=>f.before===original.before[f.path]));
const out=resolve(options['--out']);assert(!existsSync(out));for(let p=out;;p=dirname(p)){try{assert(!lstatSync(p).isSymbolicLink());}catch(e){if(e.code!=='ENOENT')throw e;}if(p===dirname(p))break;}
mkdirSync(out,{recursive:true,mode:0o700});const target=join(out,'target');mkdirSync(target,{mode:0o700});
for(const f of files)if(f.before!==null){mkdirSync(dirname(join(target,f.path)),{recursive:true,mode:0o700});writeFileSync(join(target,f.path),f.before,{mode:0o600,flag:'wx'});}
function git(args){const r=spawnSync('/usr/bin/git',['-c','core.hooksPath=/dev/null',...args],{cwd:target,env:{PATH:'/usr/bin:/bin',HOME:'/nonexistent',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'},encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();}
git(['init','-q']);git(['checkout','-qb','codex/delivery-fault']);git(['add','--all']);git(['-c','user.name=Codex','-c','user.email=codex@localhost','commit','--allow-empty','-qm','Own isolated delivery fault baseline']);
const manifest={...original,targetRoot:target,targetHead:git(['rev-parse','HEAD']),targetBranch:'codex/delivery-fault'};
const mp=join(out,'manifest.json'),journal=join(out,'intent.json');writeFileSync(mp,JSON.stringify(manifest),{mode:0o600,flag:'wx'});
const moduleUrl=pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)),'orchestration-delivery.mjs')).href;
const dp=join(out,'accepted.json');writeFileSync(dp,JSON.stringify(detail),{mode:0o600,flag:'wx'});
const runner=`import {readFileSync} from 'node:fs';import {importDelivery} from ${JSON.stringify(moduleUrl)};importDelivery(${JSON.stringify(mp)},JSON.parse(readFileSync(${JSON.stringify(dp)},'utf8')),{apply:true,journalPath:${JSON.stringify(journal)},afterWrite(){process.kill(process.pid,'SIGKILL');}});`;
const killed=spawnSync(process.execPath,['--input-type=module','-e',runner],{encoding:'utf8',timeout:20000});assert.equal(killed.signal,'SIGKILL',killed.stderr);
assert.equal(JSON.parse(readFileSync(journal)).state,'prepared');assert.equal(existsSync(join(target,files[0].path))?readFileSync(join(target,files[0].path),'utf8'):null,files[0].after);
const recovered=importDelivery(mp,detail,{apply:true,journalPath:journal});assert.equal(recovered.written.length,files.length-1);assert.equal(recovered.unchanged.length,1);
for(const f of files)assert.equal(existsSync(join(target,f.path))?readFileSync(join(target,f.path),'utf8'):null,f.after);
const replay=importDelivery(mp,detail,{apply:true,journalPath:journal});assert.equal(replay.written.length,0);
const last=files.at(-1),human='independent human edit '+randomUUID();mkdirSync(dirname(join(target,last.path)),{recursive:true,mode:0o700});writeFileSync(join(target,last.path),human);
assert.throws(()=>importDelivery(mp,detail,{apply:true,journalPath:journal}),e=>e.code==='DELIVERY_CONFLICT');assert.equal(readFileSync(join(target,last.path),'utf8'),human);
const evidence={jobId:detail.id,digest:detail.final.digest,signal:killed.signal,intentBefore:'prepared',recovered,replay,postImportHumanEditPreserved:true};writeFileSync(join(out,'evidence.json'),JSON.stringify(evidence,null,2)+'\n',{mode:0o600,flag:'wx'});console.log(JSON.stringify(evidence));
