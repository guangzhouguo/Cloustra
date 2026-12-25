import {afterEach,expect,it} from 'vitest';
import {readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {p13Fixture} from './helpers/p13-code.js';
import {codeHash} from '../src/server/orchestration/code-contract.js';
import {codeTreeHash,assertCodeFinalEvidence,finalizedCodeDiff} from '../src/server/orchestration/code-workspace.js';
const fixtures:ReturnType<typeof p13Fixture>[]=[];
const setup=()=>{const f=p13Fixture();fixtures.push(f);return f;};
afterEach(()=>{for(const f of fixtures.splice(0)){f.store.close();rmSync(f.directory,{recursive:true,force:true});}});
it('preserves a UTF8 BOM in reads and CAS instead of normalizing source bytes',()=>{
 const f=setup(),path=join(f.contract.workspaceRoot,'workspaces/fix/worker.mjs'),bom='\ufeffexport const worker=0;\n';writeFileSync(path,bom);
 expect(f.workspace().read('worker.mjs')).toMatchObject({content:bom,contentHash:codeHash(bom)});
 f.workspace().write('bom-edit','worker.mjs',codeHash(bom),'\ufeffexport const worker=1;\n');expect(readFileSync(path,'utf8')).toBe('\ufeffexport const worker=1;\n');
});
it('detects BOM-only final tree drift and includes exact BOM bytes in verified diffs',()=>{
 const f=setup(),root=join(f.contract.workspaceRoot,'workspaces/main'),path=join(root,'main.mjs');
 const receipt={contractHash:codeHash(f.contract),treeHash:codeTreeHash(root,f.contract)};
 const old=readFileSync(path,'utf8');writeFileSync(path,'\ufeff'+old);
 expect(()=>assertCodeFinalEvidence(f.contract,receipt)).toThrow(expect.objectContaining({code:'CODE_FINAL_TREE_CHANGED'}));
 const current={...receipt,treeHash:codeTreeHash(root,f.contract)};
 expect(finalizedCodeDiff(f.contract,current)).toEqual([{path:'main.mjs',before:old,after:'\ufeff'+old}]);
});
