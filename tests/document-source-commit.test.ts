import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,writeFile,readFile,rm,chmod,symlink,rename} from 'node:fs/promises';
import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {DocumentHistoryStore} from '../src/server/uw/document-history';
import {DocumentSourceCommitter} from '../src/server/uw/document-source-commit';
const scope={threadId:'11111111-1111-4111-8111-111111111111',sourceKey:'a'.repeat(64)},python=resolve('.local/pdf-editor-venv/bin/python');
let home:string,history:DocumentHistoryStore,source:string;
beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'source-commit-'));history=new DocumentHistoryStore({directory:join(home,'history')});source=join(home,'source.png');});
afterEach(async()=>{await rm(home,{recursive:true,force:true});});
const committer=(fault?: (phase:string)=>Promise<void>)=>new DocumentSourceCommitter({directory:join(home,'history'),history,python,workerPath:resolve('scripts/uw-document-worker.py'),fault});
async function ready(format='png'){
 source=join(home,'source.'+format);const before=join(home,'before.'+format),after=join(home,'after.png');
 execFileSync(python,['-c','from PIL import Image;import sys\nf=sys.argv[1];Image.new("RGBA" if f=="png" else "RGB",(30,20),(255,255,255,0) if f=="png" else "white").save(sys.argv[2],format=f.upper() if f!="jpeg" else "JPEG");Image.new("RGBA",(30,20),(255,0,0,128)).save(sys.argv[3])',format,source,after]);
 await writeFile(before,await readFile(source));const doc={id:scope.threadId,threadId:scope.threadId,sourceKey:scope.sourceKey,name:'source.'+format,kind:'image' as const,revision:0,pageCount:1,sourcePath:source,downloadUrl:'',ink:{version:1 as const,objects:[]}};
 const initial=await history.migrate(scope,[{payload:{document:doc,backgroundPath:before,compositePath:before},cause:'original',createdAt:'2026-10-22',legacyOrder:0}]);
 const prepared=await history.prepare(scope,{requestId:randomUUID(),expectedVersionId:initial.currentVersionId,cause:'manual',payload:{document:{...doc,revision:1},backgroundPath:after,compositePath:after}});
 return {initial,prepared,expected:await committer().inspectSource(source),before:await readFile(before)};
}
it.each(['png','jpeg','webp','bmp'])('writes %s in its actual format and commits exactly once',async format=>{
 const f=await ready(format),c=committer(),saved=await c.commit({prepared:f.prepared,source:f.expected});
 const bytes=await readFile(source);expect(bytes).not.toEqual(f.before);expect(saved.currentVersionId).toBe(f.prepared.version.versionId);
 expect(await c.commit({prepared:f.prepared,source:f.expected})).toEqual(saved);
 execFileSync(python,['-c','from PIL import Image;import sys\ni=Image.open(sys.argv[1]);assert i.format.lower()==sys.argv[2];assert i.size==(30,20)\nif sys.argv[2]=="png":assert i.getpixel((0,0))[3]==128',source,format]);
 expect((await history.read(scope))!.versions).toHaveLength(2);
},30000);
it.each(['prepared','source-replaced','published','before-collect'])('recovers interruption at %s without a duplicate version',async phase=>{
 const f=await ready();await expect(committer(async p=>{if(p===phase)throw Error('crash');}).commit({prepared:f.prepared,source:f.expected})).rejects.toThrow('crash');
 const c=committer();await c.recover(scope);await c.commit({prepared:f.prepared,source:f.expected});
 expect((await history.read(scope))!.versions).toHaveLength(2);expect((await sharp(await readFile(source)).metadata()).hasAlpha).toBe(true);
});
it('does not overwrite an external edit made after rendering',async()=>{
 const f=await ready(),other=await sharp({create:{width:30,height:20,channels:3,background:'blue'}}).png().toBuffer();await writeFile(source,other);
 await expect(committer().commit({prepared:f.prepared,source:f.expected})).rejects.toMatchObject({status:409});expect(await readFile(source)).toEqual(other);expect(await history.read(scope)).toEqual(f.initial);
});
it('rejects a replaced symlink and read-only original without publishing',async()=>{
 const f=await ready(),replacement=join(home,'replacement.png');await writeFile(replacement,f.before);await rm(source);await symlink(replacement,source);
 await expect(committer().commit({prepared:f.prepared,source:f.expected})).rejects.toMatchObject({status:409});expect(await readFile(replacement)).toEqual(f.before);
 await rm(source);await rename(replacement,source);await chmod(source,0o444);const expectation=await committer().inspectSource(source);
 await expect(committer().commit({prepared:f.prepared,source:expectation})).rejects.toMatchObject({status:403});expect(await history.read(scope)).toEqual(f.initial);
});
it('preserves external changes after an interrupted source replacement',async()=>{
 const f=await ready();await expect(committer(async p=>{if(p==='source-replaced')throw Error('crash');}).commit({prepared:f.prepared,source:f.expected})).rejects.toThrow();
 const external=Buffer.from('external replacement');await writeFile(source,external);await expect(committer().recover(scope)).rejects.toMatchObject({status:409});expect(await readFile(source)).toEqual(external);expect(await history.read(scope)).toEqual(f.initial);
 const state=await committer().pending(scope);expect(state).toMatchObject({state:'conflict',transactionId:f.prepared.transactionId});
 await expect(committer().discardConflict(scope,randomUUID())).rejects.toMatchObject({status:409});
 await committer().discardConflict(scope,state!.transactionId);await committer().discardConflict(scope,state!.transactionId);expect(await committer().pending(scope)).toBeUndefined();expect(await readFile(source)).toEqual(external);expect(await history.read(scope)).toEqual(f.initial);
});
it('does not replace the source for an unchanged JPEG state',async()=>{
 const f=await ready('jpeg'),payload=await history.readPayload(scope,f.initial.currentVersionId);
 const unchanged=await history.prepare(scope,{requestId:randomUUID(),expectedVersionId:f.initial.currentVersionId,payload,cause:'manual'});
 expect(await committer().commit({prepared:unchanged,source:f.expected})).toEqual(f.initial);
 expect(await committer().inspectSource(source)).toEqual(f.expected);
});
it('does not label an external change after replacement as its own saved state',async()=>{
 const f=await ready(),external=await sharp({create:{width:30,height:20,channels:3,background:'blue'}}).png().toBuffer();
 await expect(committer(async phase=>{if(phase==='source-replaced')await writeFile(source,external);}).commit({prepared:f.prepared,source:f.expected})).rejects.toMatchObject({status:409});
 expect(await readFile(source)).toEqual(external);expect(await history.read(scope)).toEqual(f.initial);
});
it('serializes competing committers across instances',async()=>{
 const f=await ready();let release!:()=>void,started!:()=>void;const entered=new Promise<void>(r=>{started=r;}),gate=new Promise<void>(r=>{release=r;});
 const active=committer(async p=>{if(p==='prepared'){started();await gate;}}).commit({prepared:f.prepared,source:f.expected});await entered;
 await expect(committer().commit({prepared:f.prepared,source:f.expected})).rejects.toMatchObject({status:409});release();await active;
 expect((await history.read(scope))!.versions).toHaveLength(2);
});
it('exports a native PDF without rasterizing it',async()=>{
 source=join(home,'source.pdf');const after=join(home,'after.pdf');
 for(const [path,text] of [[source,'Before'],[after,'After']])execFileSync(python,['-c','import pymupdf,sys\nd=pymupdf.open();p=d.new_page();p.insert_text((50,50),sys.argv[2]);d.save(sys.argv[1])',path,text]);
 const doc={id:scope.threadId,threadId:scope.threadId,sourceKey:scope.sourceKey,name:'source.pdf',kind:'pdf' as const,revision:0,pageCount:1,sourcePath:source,downloadUrl:'',ink:{version:1 as const,objects:[]}};
 const initial=await history.migrate(scope,[{payload:{document:doc,backgroundPath:source,compositePath:source},cause:'original',createdAt:'2026-10-22',legacyOrder:0}]);
 const prepared=await history.prepare(scope,{requestId:randomUUID(),expectedVersionId:initial.currentVersionId,cause:'manual',payload:{document:{...doc,revision:1},backgroundPath:after,compositePath:after}});
 await committer().commit({prepared,source:await committer().inspectSource(source)});
 execFileSync(python,['-c','import pymupdf,sys\nd=pymupdf.open(sys.argv[1]);assert "After" in d[0].get_text()',source]);
});
it('does not take the writer lock for a history read when no recovery journal exists',async()=>{
 await ready();const path=join(history.folder(scope),'.commit.lock');await writeFile(path,String(process.pid));
 await expect(committer().recover(scope)).resolves.toBeUndefined();
});
it('classifies a same-byte replacement during interrupted commit as discardable conflict',async()=>{
 const f=await ready(),c=committer(async phase=>{if(phase==='prepared')throw Error('crash');});await expect(c.commit({prepared:f.prepared,source:f.expected})).rejects.toThrow('crash');const replacement=join(home,'replacement.png');await writeFile(replacement,await readFile(source));await rename(replacement,source);
 await expect(committer().recover(scope)).rejects.toMatchObject({status:409});expect(await committer().pending(scope)).toMatchObject({state:'conflict'});await committer().discardConflict(scope,f.prepared.transactionId);expect(await committer().pending(scope)).toBeUndefined();
});
it('collects preparations rejected before a journal is created',async()=>{
 const {readdir}=await import('node:fs/promises'),f=await ready();await chmod(source,0o400);
 for(let n=0;n<6;n++){const prepared=n===0?f.prepared:await history.prepare(scope,{requestId:randomUUID(),expectedVersionId:f.initial.currentVersionId,cause:'manual',payload:{...f.prepared.payload,backgroundPath:join(home,'after.png'),compositePath:join(home,'after.png')}});await expect(committer().commit({prepared,source:{...f.expected,mode:0o100400}})).rejects.toMatchObject({status:403});}
 expect((await readdir(history.folder(scope))).filter(id=>/^[0-9a-f-]{36}$/.test(id))).toHaveLength(1);
});
it.each(['parent','readonly'])('exposes a discardable %s conflict after interrupted preparation',async change=>{
 const {mkdir}=await import('node:fs/promises'),f=await ready(),parent=join(home,'nested');await mkdir(parent);const nested=join(parent,'source.png');await writeFile(nested,await readFile(source));const expected=await committer().inspectSource(nested),c=committer(async phase=>{if(phase==='prepared')throw Error('crash');});await expect(c.commit({prepared:f.prepared,source:expected})).rejects.toThrow('crash');
 if(change==='parent'){await rename(parent,join(home,'old-parent'));await mkdir(parent);await writeFile(nested,f.before);}else await chmod(nested,0o400);
 await expect(committer().recover(scope)).rejects.toBeDefined();expect(await committer().pending(scope)).toMatchObject({state:'conflict'});await committer().discardConflict(scope,f.prepared.transactionId);expect(await committer().pending(scope)).toBeUndefined();expect(await readFile(nested)).toEqual(f.before);
});
it('can publish metadata changes when exported pixels have the same bytes as the old source',async()=>{
 const f=await ready(),base=await history.readPayload(scope,f.initial.currentVersionId);const prepared=await history.prepare(scope,{requestId:randomUUID(),expectedVersionId:f.initial.currentVersionId,cause:'manual',payload:{...base,document:{...base.document,revision:1,comments:[{id:randomUUID(),text:'Review note',markIds:[randomUUID()]}]}}});
 await expect(committer().commit({prepared,source:f.expected})).resolves.toMatchObject({currentVersionId:prepared.version.versionId});expect(await readFile(source)).toEqual(f.before);
});
