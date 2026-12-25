import test from 'node:test';
import assert from 'node:assert/strict';
import {planCatalogAppend} from '../../src/server/orchestration/catalog-plan.ts';
test('rejects an intermediate array prototype without invoking its custom iterator',()=>{let invoked=false;const proto=[];proto[Symbol.iterator]=function(){invoked=true;return [][Symbol.iterator]();};const old=[];Object.setPrototypeOf(old,proto);assert.throws(()=>planCatalogAppend(old,[{id:'new',digest:'a'.repeat(64)}]),e=>e.code==='CODE_CATALOG_INVALID');assert.equal(invoked,false);});
