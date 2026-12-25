import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import express from 'express';
import {once} from 'node:events';
import {OfficeComponents,officeComponentRoutes} from '../src/server/uw/office-components';
import {officePreviewRoutes} from '../src/server/uw/office-on-demand';
import {downloadAsset,target} from '../src/server/uw/office-install';
import {kitName} from '../src/server/uw/office-paths';
import {isAllowedPublicRequest} from '../src/server/public-policy';

const roots:string[]=[];
async function temporary(){
 const dir=await mkdtemp(join(tmpdir(),'office-components-'));roots.push(dir);return dir;
}
afterEach(async()=>{for(const dir of roots.splice(0))await rm(dir,{force:true,recursive:true});});
it('pins both engines for each supported desktop and omits platform engines from clean installs',async()=>{
 const lock=JSON.parse(await readFile('package-lock.json','utf8')).packages;
 expect(Object.keys(lock).filter(k=>k.includes('/libreoffice-kit-'))).toEqual([]);
 for(const os of ['darwin','linux','win32'] as const)for(const arch of ['arm64','x64'] as const){
  expect(target('office',os,arch)?.asset.url).toMatch(/^https:\/\/download\.documentfoundation\.org\//);
  expect(target('kit',os,arch)?.version).toBe(lock['node_modules/@deepseek-ai/libreoffice-kit'].version);
 }
 expect(target('kit','linux','ia32')).toBeUndefined();
});
it('does not extract corrupt payloads or follow non-HTTPS redirects',async()=>{
 const file=join(await temporary(),'test');
 const asset=target('kit')!.asset;
 await expect(downloadAsset(asset,file,{phase:'',received:0},async()=>new Response('bad'))).rejects.toThrow('校验失败');
 await expect(downloadAsset(asset,file,{phase:'',received:0},async()=>Response.redirect('http://example.org'))).rejects.toThrow('不安全');
});
it('requires an explicit install, ignores duplicates, keeps the old version on failure and removes only managed files',async()=>{
 const dir=await temporary(),other=join(dir,'report.docx');
 await writeFile(other,'keep');
 const download=vi.fn(async()=>{});
 const service=new OfficeComponents(dir,async()=>undefined,download,async(_id,_file,_work,out)=>{
  const dest=join(out,'node_modules',kitName(),'prebuilds.json');
  await mkdir(dirname(dest),{recursive:true});await writeFile(dest,'{}');
 });
 expect(await service.status('kit')).toMatchObject({source:'missing',supportsPreview:process.platform==='darwin'});
 expect(download).not.toHaveBeenCalled();
 expect(await service.start('kit','install')).toBe(true);
 expect(await service.start('kit','install')).toBe(false);
 await vi.waitFor(()=>expect(service.busy).toBe(0));
 expect((await service.status('kit')).source).toBe('managed');
 await writeFile(join(dir,'kit','cloustra-install.json'),JSON.stringify({owner:'cloustra',id:'kit',version:'0.0.1',bytes:2}));
 download.mockRejectedValueOnce(Error('offline'));
 expect(await service.start('kit','update')).toBe(true);
 await vi.waitFor(()=>expect(service.busy).toBe(0));
 expect(await service.status('kit')).toMatchObject({version:'0.0.1',error:expect.stringMatching(/下载/)});
 expect(await service.start('kit','remove')).toBe(true);
 await vi.waitFor(()=>expect(service.busy).toBe(0));
 expect(await service.status('kit')).toMatchObject({source:'missing',supportsPreview:process.platform==='darwin'});
 expect(await readFile(other,'utf8')).toBe('keep');
});
it('never installs over or removes a pre-existing installation',async()=>{
 const service=new OfficeComponents(await temporary(),async()=>({source:'external'}));
 for(const action of ['install','remove','update'] as const)expect(await service.start('office',action)).toBe(false);
});
it('blocks external management, rejects unknown fields and checks brain binding before reading an upload',async()=>{
 const app=express(),service=new OfficeComponents(await temporary(),async()=>undefined);
 app.use((req,res,next)=>{res.locals.accessMode=req.header('mode');next();});
 app.use('/api/office-components',officeComponentRoutes(service));
 app.use('/api/office-preview',officePreviewRoutes(async()=>({accountId:'a',sessionId:'s',brainId:'b',csrfToken:'t'})));
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const addr=server.address();if(!addr||typeof addr==='string')throw Error();
  const base='http://127.0.0.1:'+addr.port+'/api/';
  for(const method of ['GET','POST']){
   expect(isAllowedPublicRequest(method,'/api/office-components')).toBe(false);
   expect(isAllowedPublicRequest(method,'/api/office-preview')).toBe(true);
   expect((await fetch(base+'office-components',{method,headers:{mode:'public'}})).status).toBe(403);
  }
  const post={method:'POST',headers:{mode:'local','content-type':'application/json'},body:JSON.stringify({id:'office',action:'install',url:'file:///tmp/test'})};
  expect((await fetch(base+'office-components',post)).status).toBe(400);
  expect((await fetch(base+'office-preview',{method:'POST',headers:{mode:'public'}})).status).toBe(403);
 }finally{server.close();}
});
