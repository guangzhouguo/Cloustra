import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,readdir,rename,realpath} from 'node:fs/promises';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
vi.mock('node:fs/promises',async original=>({...await original<typeof fs>()}));
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {SessionFileStore} from '../src/server/uw/session-files';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
let home:string,project:string,files:SessionFileStore,context:{sessionId?:string;cwd:string;projectRoots:string[]};
const request=()=>({requestId:randomUUID()});
function store(){return new SessionFileStore({dataDir:join(home,'data'),readContext:async t=>t===b?{...context,sessionId:b}:context,assertThread:t=>{if(![a,b].includes(t))throw Object.assign(new Error('No session'),{status:404});}});}
beforeEach(async()=>{home=await realpath(await mkdtemp(join(tmpdir(),'session-files-')));project=join(home,'project');await mkdir(project);context={sessionId:a,cwd:project,projectRoots:[project]};files=store();});
afterEach(async()=>{vi.restoreAllMocks();files.close();await rm(home,{recursive:true,force:true});});
it('maps files and chat-files inside one Session and isolates other Sessions',async()=>{
 const scope=await files.scope(a);expect(scope.directory).toBe(join(project,'sessions',a,'files'));expect(scope.chatDirectory).toBe(join(project,'sessions',a,'chat-files'));
 const source=join(scope.directory,'图.png');await writeFile(source,'original');const mapped=await files.admitPath(a,source,request());expect(mapped.path).toBe(source);
 const chat=await files.admitBytes(a,Buffer.from('chat'),'消息.docx',{...request(),purpose:'chat'});expect(chat.path).toBe(join(scope.chatDirectory,'消息.docx'));
 expect((await files.admitPath(a,chat.path,request())).id).toBe(chat.id);
 const copy=await files.admitPath(b,source,request());expect(copy.id).not.toBe(mapped.id);expect(await readFile(copy.path,'utf8')).toBe('original');
 await expect(files.get(b,mapped.id)).rejects.toMatchObject({status:404});
});
it('copies external bytes once across retries, concurrent calls and store restart without overwriting names',async()=>{
 const source=join(home,'outside.docx');await writeFile(source,'native');const opts=request();
 const copies=await Promise.all([files.admitPath(a,source,opts),files.admitPath(a,source,opts)]);expect(copies[0]).toEqual(copies[1]);expect(copies[0].path).toBe(join(project,'sessions',a,'files','outside.docx'));
 files.close();files=store();expect((await files.admitPath(a,source,request())).id).toBe(copies[0].id);
 const other=join(home,'other');await mkdir(other);const sameName=join(other,'outside.docx');await writeFile(sameName,'other');const second=await files.admitPath(a,sameName,request());expect(second.path).toBe(join(project,'sessions',a,'files','outside (2).docx'));
 await expect(files.admitPath(a,sameName,opts)).rejects.toMatchObject({status:409});expect(await readFile(source,'utf8')).toBe('native');
 expect(await readdir(join(project,'sessions',a,'files'))).toHaveLength(2);
});
it('picks the first free pasted-image name without a disk round trip for every earlier image',async()=>{
 const {chatDirectory}=await files.scope(a);
 const name=(i:number)=>i===1?'image.png':`image (${i}).png`;
 await Promise.all(Array.from({length:110},(_,i)=>i+1).filter(i=>i!==101)
  .map(i=>writeFile(join(chatDirectory,name(i)),'existing')));
 const stats=vi.spyOn(fs,'lstat');
 const uploaded=await files.admitBytes(a,Buffer.from('new'),'image.png',{...request(),purpose:'chat'});
 expect(uploaded.name).toBe(name(101));
 expect(await readFile(join(chatDirectory,name(100)),'utf8')).toBe('existing');
 expect(await readFile(uploaded.path,'utf8')).toBe('new');
 const nameProbes=stats.mock.calls.filter(([path])=>String(path).startsWith(chatDirectory+'/'));
 expect(nameProbes.length).toBeLessThanOrEqual(2);
});
it('keeps stable ownership after native thread gains workspace alias and cwd changes',async()=>{
 context.sessionId=undefined;const first=await files.scope(a);context.sessionId=b;context.cwd=home;context.projectRoots=[];
 expect((await files.scope(a)).directory).toBe(first.directory);const file=await files.admitBytes(a,Buffer.from('a'),'x.txt',request());
 await rename(file.path,file.path+'.old');await writeFile(file.path,'replacement');expect((await files.get(a,file.id)).id).toBe(file.id);expect((await files.get(a,file.id)).digest).not.toBe(file.digest);
});
it('chooses the most specific project root and uses host fallback for absent or invalid roots',async()=>{
 const inner=join(project,'nested');await mkdir(inner);context={sessionId:a,cwd:inner,projectRoots:[project,inner]};expect((await files.scope(a)).directory).toBe(join(inner,'sessions',a,'files'));
 context={sessionId:b,cwd:home,projectRoots:[]};expect((await files.scope(b)).directory).toBe(join(home,'data','session-files',b,'files'));
});
it('rejects escaped Session symlinks, unsafe names and unauthorized threads',async()=>{
 const scope=await files.scope(a),external=join(home,'secret');await writeFile(external,'secret');await symlink(external,join(scope.directory,'escaped'));
 await expect(files.admitPath(a,join(scope.directory,'escaped'),request())).rejects.toMatchObject({status:403});
 await expect(files.admitBytes(a,Buffer.from('x'),'../escape',request())).rejects.toMatchObject({status:400});
 await expect(files.scope(randomUUID())).rejects.toMatchObject({status:404});
 expect(await readFile(external,'utf8')).toBe('secret');
});

it('resumes a prepared copy after restart without creating another main file',async()=>{
 const source=join(home,'interrupted.txt');await writeFile(source,'complete original');const options=request(),first=await files.admitPath(a,source,options);files.close();
 const {DatabaseSync}=await import('node:sqlite'),db=new DatabaseSync(join(home,'data','session-file-registry','files.sqlite'));
 db.prepare("UPDATE admissions SET state='prepared' WHERE request=?").run(options.requestId);db.prepare('DELETE FROM files WHERE id=?').run(first.id);db.close();files=store();
 expect(await files.admitPath(a,source,options)).toEqual(first);expect(await readdir(join(project,'sessions',a,'files'))).toEqual(['interrupted.txt']);
});
it('does not merge distinct files with equal bytes and rejects a request reused across Sessions',async()=>{
 const first=await files.admitBytes(a,Buffer.from('same'),'one.txt',request()),second=await files.admitBytes(a,Buffer.from('same'),'two.txt',request());expect(first.id).not.toBe(second.id);
 const opts=request();await files.admitBytes(a,Buffer.from('one'),'x.txt',opts);await expect(files.admitBytes(b,Buffer.from('one'),'x.txt',opts)).rejects.toMatchObject({status:409});
});
it('checks registered ownership independently of a missing primary',async()=>{
 const file=await files.admitBytes(a,Buffer.from('saved'),'offline.txt',request());await rm(file.path);await expect(files.assertOwner(a,file.id)).resolves.toBeUndefined();await expect(files.assertOwner(b,file.id)).rejects.toMatchObject({status:404});
});
it('rejects an oversized external file before copying or registering it',async()=>{
 const {open}=await import('node:fs/promises'),path=join(home,'oversized.bin'),handle=await open(path,'w');await handle.truncate(50*1024*1024+1);await handle.close();await expect(files.admitPath(a,path,{requestId:randomUUID()})).rejects.toMatchObject({status:413});expect(await files.entries()).toEqual([]);expect(await readdir((await files.scope(a)).directory)).toEqual([]);
});

it('also rejects oversized byte admissions without a primary',async()=>{await expect(files.admitBytes(a,Buffer.alloc(50*1024*1024+1),'large.bin',request())).rejects.toMatchObject({status:413});expect(await files.entries()).toEqual([]);});
it('bounds the read when a source grows beyond the limit after its initial stat',async()=>{
 const {open,appendFile}=await import('node:fs/promises'),path=join(home,'growing.bin'),handle=await open(path,'w+');await handle.truncate(50*1024*1024-1);const prototype=Object.getPrototypeOf(handle),read=prototype.read;await handle.close();vi.spyOn(prototype,'read').mockImplementationOnce(async function(this:unknown,...args:unknown[]){await appendFile(path,Buffer.from('growth'));return read.apply(this,args);});await expect(files.admitPath(a,path,request())).rejects.toMatchObject({status:413});expect(await files.entries()).toEqual([]);expect(await readdir((await files.scope(a)).directory)).toEqual([]);
});

it('registers ordinary project files by reference while keeping chat uploads and other sessions private',async()=>{
 const source=join(project,'paper.md');await writeFile(source,'paper');
 const admitted=await files.admitPath(a,source,request());expect(admitted.path).toBe(source);
 expect((await files.get(a,admitted.id)).path).toBe(source);expect((await files.entries(new Set([a])))[0]).toMatchObject({path:source,available:true});
 expect(await readdir((await files.scope(a)).directory)).toEqual([]);
 const other=await files.scope(b),privateFile=join(other.directory,'private.md');await writeFile(privateFile,'other');
 expect((await files.admitPath(a,privateFile,request())).path).not.toBe(privateFile);
 const chat=join(project,'pasted.md');await writeFile(chat,'attachment');
 expect((await files.admitPath(a,chat,{...request(),purpose:'chat'})).path).toContain('/chat-files/');
});
