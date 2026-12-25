import {it,expect,vi} from 'vitest';
import express from 'express';
import {createServer} from 'node:http';
import {desktopUpdateRoutes} from '../src/server/desktop-updates.js';
import {fetchDesktopModule} from '../src/server/desktop-module-update.js';

vi.mock('../src/server/desktop-module-update.js',async original=>({
 ...await original<typeof import('../src/server/desktop-module-update.js')>(),fetchDesktopModule:vi.fn()
}));
it('keeps update access local, validates requests and serves an archive only for an explicit matching offer',async()=>{
 const app=express(),offer={version:'1.2.3',buildId:'development-123',channel:'development' as const,fromBuildId:'development-122',
  platform:'darwin' as const,arch:'arm64' as const,name:'app.cloustra-update',size:3,sha256:'a'.repeat(64)};
 const helper=vi.mocked(fetchDesktopModule);
 app.use((req,res,next)=>{res.locals.accessMode=req.header('Test-Mode');next();});
 app.use('/api/desktop-updates',desktopUpdateRoutes({projectRoot:'/test',dataDir:'/test',token:'test',active:()=>0,connector:()=>null}));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/desktop-updates/module';
 const post=(body:unknown,mode='local')=>fetch(url,{method:'POST',headers:{'Test-Mode':mode,'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{
  for(const mode of ['public','remote'])expect((await post({},mode)).status).toBe(403);
  for(const invalid of [{url:'https://unknown.invalid'},{expected:{...offer,name:'../bad'}},{expected:null}])expect((await post(invalid)).status).toBe(400);
  expect(helper).not.toHaveBeenCalled();
  helper.mockResolvedValueOnce({update:offer}).mockResolvedValueOnce({update:offer,bytes:Buffer.from([1,2,3])});
  const checked=await post({});expect(await checked.json()).toEqual({update:offer});
  expect(checked.headers.get('cache-control')).toContain('no-store');
  const download=await post({expected:offer});
  expect(helper.mock.calls[1][1]).toEqual(offer);
  expect(download.headers.get('content-type')).toContain('application/octet-stream');
  expect([...new Uint8Array(await download.arrayBuffer())]).toEqual([1,2,3]);
 }finally{server.closeAllConnections();server.close();}
});
