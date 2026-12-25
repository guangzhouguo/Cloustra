/** Freeze a pre-existing cross-file bug. Never inject or rewrite production code. */
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {prepareDelivery} from './orchestration-delivery.mjs';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
export const P21_GOAL='Fix the pre-existing remote-file percent filename bug in the two frozen production modules. URLSearchParams query values and plain Content-Disposition filename are already literal strings: do NOT percent-decode them again. Decode URL pathname basename and valid UTF-8 filename* exactly once. If extended filename decoding fails, fall back to plain filename, then query filename, then once-decoded pathname; malformed pathname remains readable for download and false for link recognition. Preserve public TypeScript signatures, URL validation, filename priority, directory/control-character sanitization and ALL existing download limits, redirect/network policy, abort behavior, headers and cleanup. Do not add query aliases to downloader. Tests are immutable and no network or extra tools are allowed. Implement minimal changes, run your slot tests, publish/inspect exact source. Main must personally implement its slot; inspect and assess each current worker publication for correctness, compatibility and evidence using bound file/test receipts, integrate only accepted publication, run ALL final contract tests, code_finalize and complete_run. Output fields exactly implementation,validation.';
export function prepareP21(out){
 if(existsSync(out))throw Error('P21_FRESH_FIXTURE_REQUIRED');mkdirSync(out,{recursive:true,mode:0o700});
 const links='src/shared/remote-file-links.ts',download='src/server/uw/remote-files.ts';
 const testFiles=['tests/code-remote-files/links.test.mjs','tests/code-remote-files/download.test.mjs'];
 const profile={id:'p21-remote-filename-team',label:'P21 文件名修复 · Codex + DeepSeek',workerProvider:'deepseek-code',repair:{maxRounds:3},assessmentPolicy:{version:1,criteria:[{id:'correctness',label:'文件名解码与冻结回归',required:true},{id:'compatibility',label:'接口与安全检查保持',required:true},{id:'evidence',label:'当前发布与测试证据',required:true}]},readFiles:[links,download,...testFiles],testFiles,
  main:{goal:P21_GOAL,writeFiles:[links],testFiles,requiredOutputFields:['implementation','validation']},
  workers:{download:{goal:P21_GOAL,writeFiles:[download],testFiles:[testFiles[1]],requiredOutputFields:['implementation','validation']}}};
 const spec=join(out,'spec.json');writeFileSync(spec,JSON.stringify({version:1,targetRoot:root,profile},null,2),{mode:0o600});
 const delivery=prepareDelivery(spec,join(out,'frozen'));
 const team=JSON.parse(readFileSync(delivery.profiles,'utf8')).profiles[0],direct=structuredClone(team);
 direct.id='p21-remote-filename-direct';direct.label='P21 文件名修复 · Codex 单 Agent 对照';direct.main.writeFiles=[links,download];direct.main.testFiles=testFiles;direct.workers={};
 writeFileSync(join(out,'profiles.json'),JSON.stringify({version:1,profiles:[direct,team]},null,2)+'\n',{mode:0o600});
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 const source=Object.fromEntries([links,download].map(p=>{const current=readFileSync(join(root,p)),committed=execFileSync('git',['show',`HEAD:${p}`],{cwd:root});if(!current.equals(committed))throw Error('P21_BASELINE_SOURCE_MUST_BE_COMMITTED');return [p,hash(current)];}));
 const tests=spawnSync(process.execPath,['--test','--experimental-test-isolation=none',...testFiles],{cwd:team.sourceRepo,encoding:'utf8'});
 writeFileSync(join(out,'baseline-tests.json'),JSON.stringify(tests,null,2)+'\n',{mode:0o600});
 if(tests.status!==1||!tests.stdout.includes('ERR_ASSERTION')||!/tests 42/.test(tests.stdout)||!/pass 31/.test(tests.stdout)||!/fail 11/.test(tests.stdout))throw Error('P21_BASELINE_MUST_REPRODUCE_EXACT_ASSERTIONS');
 const manifest={version:1,targetHead:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),baseline:team.baseline,source,tests:Object.fromEntries(testFiles.map(p=>[p,hash(readFileSync(join(root,p)))])),goal:P21_GOAL,delivery,order:['direct','delegated'],comparison:'One fixed-order pair, same frozen source/tests/goal/model/host/tool restrictions; slot allocation differs. Not randomized, not equal token compute, not statistical evidence.',createdAt:Date.now()};
 writeFileSync(join(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600});return manifest;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){if(process.argv[2]!=='--out'||!process.argv[3])throw Error('Usage: --out PRIVATE_DIRECTORY');console.log(JSON.stringify(prepareP21(resolve(process.argv[3]))));}
