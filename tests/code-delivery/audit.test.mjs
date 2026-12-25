import test from 'node:test';
import assert from 'node:assert/strict';
import {planDelivery} from '../../scripts/lib/code-delivery-plan.mjs';
const p=()=>({path:'src/a.mjs',before:'old',after:'new'});
const invalid=fn=>assert.throws(fn,e=>e.code==='DELIVERY_INVALID');
test('exact own keys include symbols and non-enumerable properties',()=>{
 for(const key of [Symbol('hidden'),'hidden']){const file=p();Object.defineProperty(file,key,{value:1});invalid(()=>planDelivery([file],{'src/a.mjs':'old'}));const current={'src/a.mjs':'old'};Object.defineProperty(current,key,{value:1});invalid(()=>planDelivery([p()],current));}
});
test('validates every patch before reporting an earlier content conflict',()=>invalid(()=>planDelivery([p(),{path:'../escape',before:null,after:'x'}],{'src/a.mjs':'human edit','../escape':null})));
for(const path of ['src/Credentials.json','src/ID_RSA','Node_Modules/file','src/Constructor'])test('case-insensitive restricted segment '+path,()=>invalid(()=>planDelivery([{...p(),path}],{[path]:'old'})));
test('null-prototype current map is supported without prototype access',()=>{const current=Object.assign(Object.create(null),{'src/a.mjs':'old'});assert.equal(planDelivery([p()],current).writes.length,1);});
