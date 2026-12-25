import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeCodeDirectory, type CodeContract } from '../src/server/orchestration/code-contract.js';
export function createP13DirectFixture(directory:string):CodeContract {
 safeCodeDirectory(directory);if(existsSync(directory))throw Error('P13_FRESH_DIRECTORY_REQUIRED');mkdirSync(directory,{recursive:true,mode:0o700});const repo=join(directory,'source');mkdirSync(join(repo,'src'),{recursive:true});mkdirSync(join(repo,'tests'));
 writeFileSync(join(repo,'src/slug.mjs'),'export function slug(value){throw new Error("TODO slug");}\n',{mode:0o600});
 writeFileSync(join(repo,'tests/slug.test.mjs'),`import {test} from 'node:test';import assert from 'node:assert/strict';import {slug} from '../src/slug.mjs';test('ASCII slug',()=>{for(const [input,want] of [[' Hello, WORLD! ','hello-world'],['--Mac__Butler--','mac-butler'],['',''],['中文',''],['A1 B2','a1-b2']])assert.equal(slug(input),want);for(const input of [null,42,{},[]])assert.throws(()=>slug(input));});\n`,{mode:0o600});
 const git=(...args:string[])=>execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null',...args],{cwd:repo,env:{PATH:process.env.PATH,HOME:'/nonexistent',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'},encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init','-q');git('add','src/slug.mjs','tests/slug.test.mjs');git('-c','user.name=P13 Fixture','-c','user.email=p13@example.invalid','commit','-qm','Direct slug task baseline');
 const contract:CodeContract={version:1,sourceRepo:repo,baseline:git('rev-parse','HEAD'),workspaceRoot:join(directory,'code'),readFiles:['src/slug.mjs','tests/slug.test.mjs'],testFiles:['tests/slug.test.mjs'],main:{goal:'Implement slug(value): reject nonstrings, lowercase, replace each maximal run outside ASCII a-z/0-9 with a single hyphen, remove leading/trailing hyphens. Empty result is allowed. Use direct strategy, implement and test personally, then finalize and complete with no worker tasks.',writeFiles:['src/slug.mjs'],testFiles:['tests/slug.test.mjs'],requiredOutputFields:['implementation','testEvidence','limitations']},workers:{}};
 writeFileSync(join(directory,'contract.json'),JSON.stringify(contract,null,2)+'\n',{mode:0o600});writeFileSync(join(directory,'objective.txt'),'Work alone using direct strategy. Implement the exact host slot in src/slug.mjs, run the declared Node test, finalize your actual code and complete_run with acceptedResultIds []. No delegation, source checkout edits, commits, pushes or deployment.\n',{mode:0o600});return contract;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))createP13DirectFixture(resolve(process.argv[2]));
