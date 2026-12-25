import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeCodeDirectory } from '../src/server/orchestration/code-contract.js';
import { createP13CodeFixture, P13_OBJECTIVE } from './orchestration-p13-fixture.ts';
export function createP13NestedFixture(directory:string){
 safeCodeDirectory(directory);if(existsSync(directory))throw Error('P13_FRESH_DIRECTORY_REQUIRED');mkdirSync(directory,{recursive:true,mode:0o700});
 const c=createP13CodeFixture(directory),source=c.sourceRepo;mkdirSync(join(source,'src'));mkdirSync(join(source,'tests'));
 const map=(p:string)=>p.endsWith('.test.mjs')?'tests/'+p:p.endsWith('.mjs')?'src/'+p:p;
 for(const f of c.readFiles){const next=map(f);if(next!==f){renameSync(join(source,f),join(source,next));if(f.endsWith('.test.mjs'))writeFileSync(join(source,next),readFileSync(join(source,next),'utf8').replaceAll("from './","from '../src/"));}}
 c.readFiles=c.readFiles.map(map);c.testFiles=c.testFiles.map(map);
 for(const slot of [c.main,...Object.values(c.workers)]){slot.writeFiles=slot.writeFiles.map(map);slot.testFiles=slot.testFiles.map(map);}
 const git=(...args:string[])=>execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null',...args],{cwd:source,env:{PATH:process.env.PATH,HOME:'/nonexistent',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'},encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('add','-A');git('-c','user.name=P13 Fixture','-c','user.email=p13@example.invalid','commit','-qm','Nested source and tests');c.baseline=git('rev-parse','HEAD');
 writeFileSync(join(directory,'contract.json'),JSON.stringify(c,null,2)+'\n',{mode:0o600});writeFileSync(join(directory,'objective.txt'),P13_OBJECTIVE.replace('invoice.mjs','src/invoice.mjs')+'\n',{mode:0o600});return c;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){const directory=resolve(process.argv[2]);createP13NestedFixture(directory);console.log(JSON.stringify({contract:join(directory,'contract.json'),objective:join(directory,'objective.txt')}));}
