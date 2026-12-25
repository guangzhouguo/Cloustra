import {afterEach,expect,it} from 'vitest';
import {createServer,request as httpRequest} from 'node:http';
import {mkdir,mkdtemp,realpath,rm,symlink,truncate,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {PublicAccess} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {HOST_FILE_DOWNLOAD_LIMIT,HOST_TEXT_PREVIEW_LIMIT} from '../src/shared/host-files';

const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0))await close();});
async function fixture(){
  const root=await realpath(await mkdtemp(join(tmpdir(),'butler-host-files-'))),home=join(root,'home');
  await mkdir(join(home,'Documents'),{recursive:true});await mkdir(join(home,'Downloads'));
  for(const name of ['.ssh','Library','Demo.app'])await mkdir(join(home,name));
  await writeFile(join(home,'Documents','笔记.txt'),'hello <script>alert(1)</script> 世界');
  await writeFile(join(home,'Documents','empty.txt'),'');
  await writeFile(join(home,'raw.bin'),Buffer.from([0,1,2,255]));
  await writeFile(join(root,'outside.txt'),'not shared');
  await writeFile(join(home,'.ssh','secret.txt'),'private');
  await symlink(join(root,'outside.txt'),join(home,'shortcut.txt'));
  await symlink(join(home,'.ssh'),join(home,'shortcut-folder'));
  const store=new Store(join(root,'state.sqlite')),access=new PublicAccess({dataDir:root,origin:'https://files.example.test'});
  const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,hostFilesHome:home,publicAccess:access,credentialConfigured:false,token:'test-token',runtime:{send:async()=>{throw Error('no sends');},stop:async()=>{},close:async()=>{}}});
  const local=createServer(app),remote=createPublicServer(app);
  for(const server of [local,remote])await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  cleanups.push(async()=>{for(const server of [local,remote]){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}await app.locals.closeUploadTransfers();store.close();await rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});});
  const base=(server:typeof local)=>`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const get=(path:string)=>fetch(base(local)+'/api/host/files'+path);
  const publicCall=(path:string,method='GET',cookie='',body?:unknown)=>new Promise<{status:number;headers:Record<string,any>;body:any}>((resolve,reject)=>{
    const req=httpRequest(base(remote)+path,{method,headers:{Host:'files.example.test',Origin:'https://files.example.test',...(cookie?{Cookie:cookie}:{}),...(body?{'Content-Type':'application/json'}:{})}},res=>{
      let text='';res.setEncoding('utf8');res.on('data',chunk=>text+=chunk);res.on('end',()=>resolve({status:res.statusCode!,headers:res.headers,body:JSON.parse(text)}));res.on('error',reject);
    });req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
  });
  return {root,home,get,access,publicCall};
}
const pathQuery=(path:string)=>'?path='+encodeURIComponent(path);

it('lists ordinary files and folders, with parent, shortcuts, filtering and pagination',async()=>{
  const {home,get}=await fixture();
  const result=await get(''),page=await result.json();
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(page.parent).toBeNull();expect(page.root).toBe(home);
  expect(page.items.map((x:any)=>x.name)).toEqual(['Documents','Downloads','raw.bin']);
  expect(page.shortcuts.map((x:any)=>x.name)).toEqual(['主目录','文稿','下载']);
  const folder=await(await get(pathQuery(join(home,'Documents')))).json();expect(folder.parent).toBe(home);
  expect(new Set(folder.items.map((x:any)=>x.name))).toEqual(new Set(['empty.txt','笔记.txt']));
  await Promise.all(Array.from({length:105},(_,i)=>writeFile(join(home,'Downloads',`note-${String(i).padStart(3,'0')}.txt`),'x')));
  const first=await(await get(pathQuery(join(home,'Downloads')))).json();expect(first.items).toHaveLength(100);expect(first.nextOffset).toBe(100);
  const second=await(await get(pathQuery(join(home,'Downloads'))+'&offset=100')).json();expect(second.items).toHaveLength(5);expect(second.nextOffset).toBeNull();
  const filtered=await(await get(pathQuery(join(home,'Downloads'))+'&search=note-104')).json();expect(filtered.items.map((x:any)=>x.name)).toEqual(['note-104.txt']);
});

it('previews UTF-8 safely and downloads exact bytes; refuses changed file revisions',async()=>{
  const {home,get}=await fixture(),path=join(home,'Documents','笔记.txt');
  const result=await get('/preview'+pathQuery(path)),view=await result.json();
  expect(view).toMatchObject({kind:'text',text:'hello <script>alert(1)</script> 世界',truncated:false});
  expect(result.headers.get('content-type')).toContain('application/json');
  const file=await get('/download'+pathQuery(path)+'&revision='+view.revision);
  expect(file.headers.get('content-type')).toContain('application/octet-stream');
  expect(file.headers.get('content-disposition')).toMatch(/^attachment;/);
  expect(file.headers.get('content-security-policy')).toContain('sandbox');
  expect(file.headers.get('cache-control')).toBe('no-store');expect(await file.text()).toBe(view.text);
  await writeFile(path,'changed');expect((await get('/download'+pathQuery(path)+'&revision='+view.revision)).status).toBe(409);
  const empty=await(await get('/preview'+pathQuery(join(home,'Documents','empty.txt')))).json();expect(empty).toMatchObject({kind:'text',text:''});
  expect((await get('/download'+pathQuery(join(home,'Documents','empty.txt'))+'&revision='+empty.revision)).status).toBe(200);
});

it('bounds text previews and downloads; does not execute HTML, SVG or binary previews',async()=>{
  const {home,get}=await fixture(),large=join(home,'large.txt');
  await writeFile(large,'a'.repeat(HOST_TEXT_PREVIEW_LIMIT-1)+'世界');
  const preview=await(await get('/preview'+pathQuery(large))).json();expect(preview.kind).toBe('text');expect(preview.truncated).toBe(true);expect(preview.text).toBe('a'.repeat(HOST_TEXT_PREVIEW_LIMIT-1));
  await truncate(large,HOST_FILE_DOWNLOAD_LIMIT+1);
  const next=await(await get('/preview'+pathQuery(large))).json();expect((await get('/download'+pathQuery(large)+'&revision='+next.revision)).status).toBe(413);
  expect((await(await get('/preview'+pathQuery(join(home,'raw.bin')))).json()).kind).toBe('download');
  await writeFile(join(home,'page.html'),'<img src=x onerror=alert(1)>');
  expect((await(await get('/preview'+pathQuery(join(home,'page.html')))).json()).kind).toBe('text');
  await writeFile(join(home,'picture.svg'),'<svg onload="alert(1)"/>');
  expect((await(await get('/preview'+pathQuery(join(home,'picture.svg')))).json()).kind).toBe('text');
  const sharp=(await import('sharp')).default;await writeFile(join(home,'image.png'),await sharp({create:{width:8,height:8,channels:3,background:'red'}}).png().toBuffer());
  expect(await(await get('/preview'+pathQuery(join(home,'image.png')))).json()).toMatchObject({kind:'image',mime:'image/png'});
});

it('rejects hidden paths, outside paths, symlinks, packages and invalid query shapes',async()=>{
  const {root,home,get}=await fixture();
  for(const path of [root,join(home,'.ssh'),join(home,'Library'),join(home,'Demo.app'),join(home,'shortcut-folder')]){
    expect((await get(pathQuery(path))).status).toBe(403);
    expect((await get('/preview'+pathQuery(path))).status).toBe(403);
  }
  expect((await get('/preview'+pathQuery(join(home,'shortcut.txt')))).status).toBe(403);
  expect((await get('/preview'+pathQuery(join(home,'Documents')))).status).toBe(400);
  expect((await get('?path=relative')).status).toBe(400);
  expect((await get('?offset=-1')).status).toBe(400);
  expect((await get('?unknown=yes')).status).toBe(400);
  expect((await get('/download'+pathQuery(join(home,'raw.bin')))).status).toBe(400);
  expect((await get(pathQuery(join(home,'missing')))).status).toBe(404);
});

it('requires public pairing for every file endpoint and immediately respects revocation',async()=>{
  const {home,access,publicCall}=await fixture();
  const path='/api/host/files',preview=path+'/preview'+pathQuery(join(home,'raw.bin'));
  for(const route of [path,preview,path+'/download'+pathQuery(join(home,'raw.bin'))+'&revision='+'a'.repeat(64)])expect((await publicCall(route)).status).toBe(401);
  const paired=await publicCall('/api/mobile/pair','POST','',{invite:access.createInvite().token,deviceName:'test'});expect(paired.status).toBe(200);
  const cookie=paired.headers['set-cookie'][0].split(';')[0];
  const page=await publicCall(path,'GET',cookie);expect(page.status).toBe(200);expect(page.headers['cache-control']).toBe('no-store');
  expect((await publicCall(preview,'GET',cookie)).status).toBe(200);
  expect((await publicCall(path,'POST',cookie)).status).toBe(403);
  access.revoke(access.getSession(cookie)!.id);
  expect((await publicCall(preview,'GET',cookie)).status).toBe(401);
});
