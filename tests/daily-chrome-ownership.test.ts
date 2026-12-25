import {it,expect} from 'vitest';
import {mkdtemp,rm,stat,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {dailyChromeFixture} from './helpers/daily-chrome-fixture';
it('recovers only saved owner/source ids in the same browser epoch without opening or importing a tab',async()=>{
 const f=await dailyChromeFixture(),dir=await mkdtemp(join(tmpdir(),'daily-owned-')),path=join(dir,'owned.json');let host=new DailyChromeHost(f.bridge,{registryPath:path});try{const source=await host.open('phone-a');await host.dispose();expect((await stat(path)).mode&0o777).toBe(0o600);expect(await readFile(path,'utf8')).not.toMatch(/https?:|cookie|password/);const created=f.operations.filter(o=>o.kind==='create').length;host=new DailyChromeHost(f.bridge,{registryPath:path});await host.restore();expect(host.list('phone-a').map(s=>s.id)).toEqual([source.id]);expect(host.list('phone-b')).toEqual([]);expect(f.operations.filter(o=>o.kind==='create')).toHaveLength(created);expect(f.tabs.has(1)).toBe(true);}finally{await host.dispose();await f.close();await rm(dir,{recursive:true,force:true});}
});
import {randomUUID} from 'node:crypto';
import {vi} from 'vitest';
it('restores pending ownership and releases expired grants without closing Mac tabs or leaking source slots',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'daily-pending-')),path=join(dir,'owned.json'),known=new Set<string>(),released:string[]=[],epoch=randomUUID();let listener:any;const port={state:{connected:true,epoch},onEvent:(fn:any)=>{listener=fn;return()=>{};},onConnection:()=>()=>{},create:async()=>{if(known.size>=8)throw Error('Source tab limit');const sourceId=randomUUID();known.add(sourceId);return {sourceId,value:{}};},call:async()=>({}),adopt(){},recover(_owner:string,id:string){if(!known.has(id))throw Error('missing');},releasePending:async(_owner:string,_parent:string,id:string)=>{released.push(id);known.delete(id);}} as any;
 let host=new DailyChromeHost(port,{registryPath:path});const clock=Date.now();
 try{const parent=await host.open('phone'),documentId=randomUUID();parent.accept({kind:'source.navigation',documentId,url:'https://source.test/'});for(let n=0;n<7;n++){const actionId=randomUUID(),childId=randomUUID();known.add(childId);host.beginAction('phone',parent.id,actionId);listener(parent.id,{kind:'source.child',childId,actionId,documentId,proven:false});}expect(host.pendingTabs('phone')).toHaveLength(7);await host.dispose();host=new DailyChromeHost(port,{registryPath:path});await host.restore();expect(host.pendingTabs('phone')).toHaveLength(7);vi.spyOn(Date,'now').mockReturnValue(clock+901000);await host.open('phone');expect(released).toHaveLength(7);expect(known.size).toBe(2);expect(host.pendingTabs('phone')).toEqual([]);
 }finally{vi.restoreAllMocks();await host.dispose();await rm(dir,{recursive:true,force:true});}
});

it('recovers fifty retained sources from the private registry and can close every recovered page',async()=>{
 const f=await dailyChromeFixture(),dir=await mkdtemp(join(tmpdir(),'daily-owned-many-')),path=join(dir,'owned.json');let host=new DailyChromeHost(f.bridge,{registryPath:path});
 try{const ids=[];for(let n=0;n<50;n++)ids.push((await host.open('phone')).id);await host.dispose();host=new DailyChromeHost(f.bridge,{registryPath:path});await host.restore();expect(host.list('phone').map(s=>s.id)).toEqual(ids);for(const id of ids)await host.close('phone',id);expect(host.list('phone')).toEqual([]);expect(f.tabs.size).toBe(1);}
 finally{await host.dispose();await f.close();await rm(dir,{recursive:true,force:true});}
});
