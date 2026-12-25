import {openTestModel} from './model-service-fixture.js';
import {afterEach,expect,it} from 'vitest';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
const cleanup:Array<()=>unknown>=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
it('fences all legacy model snapshots and task bindings after owner source selection without deleting original settings',async()=>{
 const root=mkdtempSync(join(tmpdir(),'brain-source-guard-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
 const service=await openTestModel({dataDir:root,legacyModel:'deepseek-flash',readLegacyKey:async()=>'fixture-private-key'});cleanup.push(()=>service.close());
 let selected=false;service.configureSourceGuard(()=>{if(selected)throw Error('owner source only');});
 service.bind('uw','original');const previous=(await service.authorizedSnapshot());selected=true;
 await expect(service.authorizedSnapshot()).rejects.toThrow('owner source only');expect(()=>service.assertBinding('uw','original')).toThrow('owner source only');
 selected=false;expect((await service.authorizedSnapshot())).toEqual(previous);
});
