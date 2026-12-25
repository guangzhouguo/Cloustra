import {afterEach,expect,it} from 'vitest';
import express from 'express';
import {createServer,type Server} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PublicAccess} from '../src/server/public-access';
import {publicRoutes} from '../src/server/public-routes';
const roots:string[]=[],servers:Server[]=[];
afterEach(async()=>{for(const s of servers.splice(0)){s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()));}for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true});});
async function fixture(preferred:()=>Promise<string|null>){
 const dataDir=mkdtempSync(join(tmpdir(),'preview-invite-'));roots.push(dataDir);
 const access=new PublicAccess({dataDir,origin:'https://public.example',basePath:'/computers/11111111-1111-4111-8111-111111111111'});
 const app=express();app.use((req,res,next)=>{res.locals.accessMode=req.header('X-Test-Remote')?'public':'local';next();});
 app.use('/api',publicRoutes(access,value=>value==='test-token',()=>{},preferred));
 const server=createServer(app);servers.push(server);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 return {access,base:`http://127.0.0.1:${(server.address() as {port:number}).port}`};
}
it('shows and invites through the latest mobile gateway while retaining the same pairing authority',async()=>{
 const f=await fixture(async()=>'https://preview.example:8443/');
 const admin=await (await fetch(f.base+'/api/public/admin')).json();expect(admin).toMatchObject({origin:'https://preview.example:8443',url:'https://preview.example:8443/'});
 const response=await fetch(f.base+'/api/public/admin/invite',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'test-token'},body:'{}'});
 expect(response.status).toBe(200);const invite=await response.json();expect(invite.url).toBe('https://preview.example:8443/#invite='+invite.token);
 expect(f.access.pair(invite.token,'test').session.deviceName).toBe('test');expect(f.access.origin).toBe('https://public.example');
 expect((await fetch(f.base+'/api/public/admin',{headers:{'X-Test-Remote':'1'}})).status).toBe(403);
});
it.each([null,'http://preview.example/','https://user:pass@preview.example/','https://preview.example/path','https://preview.example/#token'])('retains the existing entry when the preferred entry is invalid: %s',async value=>{
 const f=await fixture(async()=>value),admin=await (await fetch(f.base+'/api/public/admin')).json();
 expect(admin.url).toBe('https://public.example/computers/11111111-1111-4111-8111-111111111111/');
});
