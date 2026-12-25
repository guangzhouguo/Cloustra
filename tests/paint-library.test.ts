import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {IDBFactory,IDBDatabase} from 'fake-indexeddb';
import {PaintLibrary,validatePaintFile} from '../src/client/paint-library';
import {canPaintDocument} from '../src/client/paint-events';
import type {UwDocument} from '../src/shared/uw-documents';

beforeEach(()=>{globalThis.indexedDB=new IDBFactory();});
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
const image=()=>new File([new Uint8Array([137,80,78,71])],'drawing.png',{type:'image/png'});
it('retains saved bytes across instances without overwriting same-name versions',async()=>{
  const first=new PaintLibrary('mac-a');
  const one=await first.save(image()),two=await first.save(image());
  expect(one.id).not.toBe(two.id);
  const reader=new PaintLibrary('mac-a'),list=await reader.list();
  expect(list).toHaveLength(2);
  expect(new Uint8Array(await (await reader.file(one.id))!.arrayBuffer())).toEqual(new Uint8Array([137,80,78,71]));
});
it('never reads another computer’s saved work even by known id',async()=>{
  const a=new PaintLibrary('mac-a'),b=new PaintLibrary('linux-b');const row=await a.save(image());
  expect(await b.list()).toEqual([]);expect(await b.file(row.id)).toBeUndefined();
  await b.remove(row.id);expect(await a.file(row.id)).toBeDefined();
});
it('clears only revoked computer storage',async()=>{
  const a=new PaintLibrary('mac-a'),b=new PaintLibrary('linux-b');await a.save(image());await b.save(image());
  await a.clear();expect(await new PaintLibrary('mac-a').list()).toEqual([]);expect(await b.list()).toHaveLength(1);
});
it('rejects late reads after revocation instead of returning bytes to a new connection',async()=>{
  const stale=new PaintLibrary('mac-read');const row=await stale.save(image());
  const transaction=IDBDatabase.prototype.transaction;let clearing:Promise<void>|undefined;
  vi.spyOn(IDBDatabase.prototype,'transaction').mockImplementation(function(this:IDBDatabase,...args){
    const tx=transaction.apply(this,args);
    if(args[1]==='readonly')tx.addEventListener('complete',()=>{clearing=new PaintLibrary('mac-read').clear();},{once:true});
    return tx;
  });
  await expect(stale.file(row.id)).rejects.toThrow(/连接已更改/);await clearing;
});
it('rejects a library from before another tab revoked this computer',async()=>{
  const values=new Map<string,string>();vi.stubGlobal('window',{localStorage:{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)}});
  const stale=new PaintLibrary('mac-cross-tab');values.set('mac-cross-tab:revoked','another-tab-revoked');
  await expect(stale.save(image())).rejects.toThrow(/连接已更改/);
});
it('offers M editing for every supported image and layered document extension',()=>{
  for(const name of ['a.GIF','a.tiff','a.svg','a.psd','a.png','a.pcraft'])expect(canPaintDocument({name,kind:'file'} as UwDocument)).toBe(true);
  expect(canPaintDocument({name:'a.html',kind:'file'} as UwDocument)).toBe(false);
});
it('rejects unsupported, empty and oversized documents before storage',async()=>{
  for(const file of [new File(['<script>'],'x.html'),new File([],'x.png'),{name:'x.psd',size:50*1024*1024+1}])expect(()=>validatePaintFile(file)).toThrow();
  expect(()=>validatePaintFile({name:'layers.PSD',size:1024})).not.toThrow();
  expect(()=>validatePaintFile({name:'../x.png',size:10})).toThrow();
});
it('reports storage denial instead of pretending the work was persisted',async()=>{
  vi.stubGlobal('indexedDB',undefined);
  await expect(new PaintLibrary('mac-a').save(image())).rejects.toThrow();
});
it('does not let a late pre-revocation callback restore a cleared work',async()=>{
  const stale=new PaintLibrary('mac-a');await stale.save(image());
  await new PaintLibrary('mac-a').clear();
  await expect(stale.save(image())).rejects.toThrow();
  expect(await new PaintLibrary('mac-a').list()).toEqual([]);
  await expect(new PaintLibrary('mac-a').save(image())).resolves.toHaveProperty('id');
});
it('retains an explicit region association only for its own saved filename, across reloads',async()=>{
 const id='11111111-1111-4111-8111-111111111111';const library=new PaintLibrary('paint-region');
 const saved=await library.save(new File(['image'],`sky--region-${id}.psd`),id);
 expect((await new PaintLibrary('paint-region').list())[0]).toMatchObject({id:saved.id,regionId:id});
 const unrelated=await library.save(image());expect(unrelated.regionId).toBeUndefined();
 await expect(library.save(image(),id)).rejects.toThrow();
});
it('updates the same explicitly identified local artwork without accumulating region exports',async()=>{
 const library=new PaintLibrary('local-stable'),first=await library.save(image());
 const updated=await library.save(new File(['latest composite'],'drawing.png'),undefined,first.id);
 expect(updated.id).toBe(first.id);expect(await library.list()).toHaveLength(1);
 expect(await (await new PaintLibrary('local-stable').file(first.id))!.text()).toBe('latest composite');
 const second=await library.save(image());expect(second.id).not.toBe(first.id);
});
