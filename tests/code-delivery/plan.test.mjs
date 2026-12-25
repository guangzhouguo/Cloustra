import test from 'node:test';
import assert from 'node:assert/strict';
import {planDelivery} from '../../scripts/lib/code-delivery-plan.mjs';
const patch=(path='src/a.mjs',before='old',after='new')=>({path,before,after});
const fails=(fn,code='DELIVERY_INVALID')=>assert.throws(fn,e=>e.code===code);
test('plans replacement, creation, deletion without mutating input',()=>{
 const files=[patch(),patch('src/b.mjs',null,'born'),patch('src/c.mjs','gone',null)];
 const current={'src/a.mjs':'old','src/b.mjs':null,'src/c.mjs':'gone'};
 const original=JSON.stringify([files,current]);
 assert.deepEqual(planDelivery(files,current),{writes:files,unchanged:[]});assert.equal(JSON.stringify([files,current]),original);
});
test('recovery skips exact already-applied prefix',()=>assert.deepEqual(planDelivery([patch(),patch('src/b.mjs')],{'src/a.mjs':'new','src/b.mjs':'old'}),{writes:[patch('src/b.mjs')],unchanged:['src/a.mjs']}));
test('conflict in last file prevents returning any plan',()=>fails(()=>planDelivery([patch(),patch('src/b.mjs')],{'src/a.mjs':'old','src/b.mjs':'human edit'}),'DELIVERY_CONFLICT'));
test('distinguishes empty text and absent files',()=>assert.deepEqual(planDelivery([patch('src/a.mjs',null,'')],{'src/a.mjs':null}).writes,[patch('src/a.mjs',null,'')]));
test('completed create and delete recover without writes',()=>assert.deepEqual(planDelivery([patch('src/a.mjs',null,'x'),patch('src/b.mjs','x',null)],{'src/a.mjs':'x','src/b.mjs':null}),{writes:[],unchanged:['src/a.mjs','src/b.mjs']}));
for(const path of ['../escape','/tmp/x','a//b','a/./b','a/../b','a\\b','.git/config','node_modules/a','src/.env','credentials.json','id_rsa','a\u0000b','x/constructor','__proto__','a/'.repeat(102)])test('rejects unsafe path '+JSON.stringify(path),()=>fails(()=>planDelivery([patch(path)],{[path]:'old'})));
for(const files of [[],Array.from({length:17},(_,i)=>patch('src/f'+i)),[patch(),patch()],[{...patch(),extra:1}],[patch('src/a.mjs','same','same')],[patch('src/a.mjs',1,'x')],[patch('src/a.mjs','old','x'.repeat(64001))],[patch('src/a.mjs','old','\ud800')]])test('rejects invalid patch '+JSON.stringify(files).slice(0,70),()=>fails(()=>planDelivery(files,{'src/a.mjs':'old'})));
test('rejects missing, extra and inherited current keys',()=>{fails(()=>planDelivery([patch()],{}));fails(()=>planDelivery([patch()],{'src/a.mjs':'old',other:null}));fails(()=>planDelivery([patch()],Object.create({'src/a.mjs':'old'})));});
test('UTF8 byte ceiling and exact whitespace',()=>{fails(()=>planDelivery([patch('src/a.mjs',null,'中'.repeat(21334))],{'src/a.mjs':null}));assert.equal(planDelivery([patch('src/a.mjs','old\n','new\n')],{'src/a.mjs':'old\n'}).writes[0].after,'new\n');});
