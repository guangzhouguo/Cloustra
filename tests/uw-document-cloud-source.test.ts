import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileSearchFsFlags} from '../src/server/file-search-fs-safety';
import {UwDocuments} from '../src/server/uw/documents';
import {SessionFileStore} from '../src/server/uw/session-files';

vi.mock('node:os',async importOriginal=>({...await importOriginal<typeof import('node:os')>(),platform:()=> 'darwin'}));
vi.mock('../src/server/file-search-fs-safety',()=>({fileSearchFsFlags:vi.fn()}));
const thread=randomUUID(),flags=vi.mocked(fileSearchFsFlags);
const offline=new Set<string>();
let root:string,directory:string,project:string,files:SessionFileStore,docs:UwDocuments;
beforeEach(async()=>{
  root=await realpath(await mkdtemp(join(tmpdir(),'m-cloud-')));
  directory=join(root,'documents');project=join(root,'project');await mkdir(project);
  files=new SessionFileStore({dataDir:root,assertThread:()=>{},readContext:async()=>({cwd:project,projectRoots:[project]})});
  docs=new UwDocuments({directory,sessionFiles:files});
  offline.clear();
  flags.mockReset().mockImplementation(async path=>({dataless:offline.has(path),hidden:false,alias:false,bundle:false}));
});
afterEach(async()=>{files.close();await rm(root,{recursive:true,force:true});});

it.each(['project','session'] as const)('preserves a %s snapshot without importing placeholder bytes, then observes the downloaded change once',async origin=>{
  const path=join(project,'source.tex');
  await writeFile(path,'original');
  const doc=origin==='project'?await docs.open(thread,path):await docs.openBytes(thread,Buffer.from('original'),'upload.tex');
  const before=await docs.history(thread,doc.id),manifest=join(directory,doc.id,'manifest.json');
  const record=JSON.parse(await readFile(manifest,'utf8'));
  record.sourceError='原文件更新暂不能打开，仍保留上次版本。';
  await writeFile(manifest,JSON.stringify(record));
  // The changed bytes would create a new revision if refresh read through the placeholder.
  await writeFile(doc.sourcePath,'downloaded change');offline.add(doc.sourcePath);
  const current=(await docs.refresh(thread)).items[0];
  expect(current).toMatchObject({id:doc.id,sourceNotDownloaded:true,sourceMissing:false,revision:0});
  expect(current.sourceError).toBeUndefined();
  const stamp=await stat(manifest);
  docs=new UwDocuments({directory,sessionFiles:files});
  expect(await docs.openCurrent(thread,doc.id)).toMatchObject({sourceNotDownloaded:true,revision:0});
  expect((await docs.download(thread,doc.id)).bytes.toString()).toBe('original');
  await docs.refresh(thread);
  expect((await stat(manifest)).ino).toBe(stamp.ino);
  expect(await docs.history(thread,doc.id)).toEqual(before);
  offline.clear();
  const downloaded=(await docs.refresh(thread)).items[0];
  expect(downloaded.sourceNotDownloaded).toBeUndefined();
  expect(downloaded.sourceError).toBeUndefined();
  expect((await docs.download(thread,doc.id)).bytes.toString()).toBe('downloaded change');
  await docs.refresh(thread);
  expect((await docs.history(thread,doc.id)).versions).toHaveLength(2);
});

it('clears the placeholder flag on unchanged bytes and still reports missing files and unrelated errors',async()=>{
  const doc=await docs.openBytes(thread,Buffer.from('same'),'source.txt');
  const manifest=join(directory,doc.id,'manifest.json'),record=JSON.parse(await readFile(manifest,'utf8'));
  record.sourceError='保存冲突，需核对修改。';await writeFile(manifest,JSON.stringify(record));
  offline.add(doc.sourcePath);
  const item=(await docs.refresh(thread)).items[0];
  expect(item.sourceNotDownloaded).toBe(true);
  expect(item.sourceError).toBe(record.sourceError);
  offline.clear();
  expect((await docs.refresh(thread)).items[0].sourceNotDownloaded).toBeUndefined();
  expect((await docs.history(thread,doc.id)).versions).toHaveLength(1);
  offline.add(doc.sourcePath);await docs.refresh(thread);
  await rm(doc.sourcePath);
  const missing=(await docs.refresh(thread)).items[0];
  expect(missing.sourceNotDownloaded).toBeUndefined();
  expect(missing.sourceMissing).toBe(true);
  expect(missing.sourceError).toBeTruthy();
});

it('never promises an available copy when the history asset is missing',async()=>{
  const doc=await docs.openBytes(thread,Buffer.from('same'),'missing.txt');
  const history=await docs.history(thread,doc.id);
  await rm(join(directory,'.history',thread,doc.sourceKey!,history.currentVersionId,'composite'));
  offline.add(doc.sourcePath);
  const current=(await docs.refresh(thread)).items[0];
  expect(current.sourceNotDownloaded).toBeUndefined();
  expect(current.sourceError).toBeTruthy();
});

it('keeps a legacy copy and falls back to normal refresh if the metadata reader fails',async()=>{
  const path=join(project,'legacy.txt');await writeFile(path,'old');
  const legacy=new UwDocuments({directory}),doc=await legacy.open(thread,path);
  offline.add(path);await writeFile(path,'new');
  expect((await legacy.refresh(thread)).items).toEqual([expect.objectContaining({id:doc.id,sourceNotDownloaded:true})]);
  expect((await legacy.download(thread,doc.id)).bytes.toString()).toBe('old');
  flags.mockRejectedValueOnce(Error('metadata unavailable'));
  const refreshed=(await legacy.refresh(thread)).items;
  expect(refreshed).toHaveLength(2);
  expect(refreshed.every(item=>!item.sourceNotDownloaded)).toBe(true);
});
