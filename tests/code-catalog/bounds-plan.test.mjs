import test from 'node:test';
import assert from 'node:assert/strict';
import {planCatalogAppend} from '../../src/server/orchestration/catalog-plan.ts';
const row=id=>({id,digest:'a'.repeat(64)});
const invalid=fn=>assert.throws(fn,e=>e.code==='CODE_CATALOG_INVALID');
for(const kind of ['existing','incoming'])test('rejects oversize '+kind+' before enumerating indexes',()=>{let enumerated=false;const a=new Proxy(Array(kind==='existing'?257:33),{ownKeys(target){enumerated=true;return Reflect.ownKeys(target);}});invalid(()=>planCatalogAppend(kind==='existing'?a:[],kind==='incoming'?a:[row('new')]));assert.equal(enumerated,false);});
test('rejects numeric-looking properties that are not in-range array indexes',()=>{const old=[];Object.defineProperty(old,'4294967295',{value:row('hidden'),enumerable:true});invalid(()=>planCatalogAppend(old,[row('new')]));});
test('does not invoke a custom inherited iterator',()=>{let invoked=false;const old=[row('old')];Object.setPrototypeOf(old,{[Symbol.iterator](){invoked=true;return [][Symbol.iterator]();}});invalid(()=>planCatalogAppend(old,[row('new')]));assert.equal(invoked,false);});
