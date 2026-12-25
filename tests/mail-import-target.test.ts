import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {afterEach,it,expect} from 'vitest';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {UwDocuments} from '../src/server/uw/documents';
import {mailImportTargets} from '../src/client/mail/import-targets';
import {resolveMailImportTarget} from '../src/server/mail/import-target';
const cleanup:Array<()=>Promise<void>|void>=[];afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
it('admits mail files into the real native M owner for a distinct App Session and preserves legacy native/server targets',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mail-import-'));cleanup.push(()=>rm(root,{recursive:true,force:true}));
 const workspace=new WorkspaceStore(join(root,'workspace.sqlite'));cleanup.push(()=>workspace.close());
 const project=workspace.createProjectDraft(randomUUID(),'project',[root]);
 const app=workspace.createSessionDraft(randomUUID(),project.id,'Bound',root),native=randomUUID(),server=randomUUID();workspace.bindSession(app.id,native);
 const sessions=[workspace.getSession(app.id)!];expect(app.id).not.toBe(native);
 const documents=new UwDocuments({directory:join(root,'documents'),assertThread:async id=>{if(id!==native&&id!==server)throw Error('Not a native/file owner');}});
 const target=mailImportTargets(sessions)[0];
 const doc=await documents.openBytes(target.id,Buffer.from('mail attachment'),'notes.txt',{convertToPages:false,requestId:randomUUID()});expect(doc.threadId).toBe(native);
 for(const submitted of [app.id,native,server]){const id=resolveMailImportTarget(workspace,submitted),saved=await documents.openBytes(id,Buffer.from('mail attachment'),'notes.txt',{convertToPages:false,requestId:randomUUID()});expect(saved.threadId).toBe(submitted===app.id?native:submitted);}
 expect(mailImportTargets(sessions,[{id:server,title:'Server Session'}]).map(t=>t.id)).toEqual([native,server]);
});
it('omits unsupported unbound, ZCode and archived destinations and rejects their App IDs before admission',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mail-import-'));cleanup.push(()=>rm(root,{recursive:true,force:true}));const workspace=new WorkspaceStore(join(root,'workspace.sqlite'));cleanup.push(()=>workspace.close());
 const project=workspace.createProjectDraft(randomUUID(),'project',[root]),app=workspace.createSessionDraft(randomUUID(),project.id,'unbound',root);
 const unbound=workspace.getSession(app.id)!,zcode={...unbound,id:randomUUID(),agent:'zcode' as const,nativeThreadId:randomUUID()},archived={...unbound,id:randomUUID(),nativeThreadId:randomUUID(),archived:true};
 expect(mailImportTargets([unbound,zcode,archived])).toEqual([]);
 expect(()=>resolveMailImportTarget(workspace,app.id)).toThrow();
 for(const session of [zcode,archived])expect(()=>resolveMailImportTarget({getSession:id=>id===session.id?session:null},session.id)).toThrow();
});
