import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogCanonicalJson,catalogValueHash} from '../../src/server/orchestration/catalog-canonical.ts';
test('rejects array that cannot fit the remaining node budget before enumerating own properties',()=>{let enumerated=false;const a=new Proxy(Array(10000),{ownKeys(target){enumerated=true;return Reflect.ownKeys(target);}});assert.throws(()=>catalogCanonicalJson(a),e=>e.code==='CODE_CATALOG_VALUE_INVALID');assert.equal(enumerated,false);});
test('keeps canonical digests and valid remaining-budget boundary stable',()=>{assert.equal(catalogCanonicalJson([1,null,'中']),'[1,null,"中"]');assert.equal(catalogCanonicalJson(Array(9999).fill(null)),JSON.stringify(Array(9999).fill(null)));assert.equal(catalogValueHash({b:2,a:1}),catalogValueHash({a:1,b:2}));});
