import {it,expect} from 'vitest';
import express from 'express';
import {computerRoutes,type ComputerAccess} from '../src/server/computer-access';
it('serves maintenance account proxies only to local clients and validates reveal requests',async()=>{
 const calls:unknown[]=[],app=express();app.use((req,res,next)=>{res.locals.accessMode=req.headers['x-fixture-mode'];next();});
 app.use('/api/computers',computerRoutes({admin:async(...args:unknown[])=>{calls.push(args);return {accounts:[]};}} as unknown as ComputerAccess));
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
 try{
  for(const mode of ['remote','public']){
   expect((await fetch(base+'/api/computers/admin/accounts',{headers:{'x-fixture-mode':mode}})).status).toBe(403);
   expect((await fetch(base+'/api/computers/admin/accounts/invitation',{method:'POST',headers:{'x-fixture-mode':mode,'Content-Type':'application/json'},body:JSON.stringify({accountId:'8a0a0000-0000-4000-8000-000000000001'})})).status).toBe(403);
  }
  expect((await fetch(base+'/api/computers/admin/accounts/remove-pending',{method:'POST',headers:{'x-fixture-mode':'public','Content-Type':'application/json'},body:JSON.stringify({accountId:'8a0a0000-0000-4000-8000-000000000001'})})).status).toBe(403);
  expect(calls).toEqual([]);
  expect((await fetch(base+'/api/computers/admin/accounts',{headers:{'x-fixture-mode':'local'}})).status).toBe(200);
  expect((await fetch(base+'/api/computers/admin/accounts/invitation',{method:'POST',headers:{'x-fixture-mode':'local','Content-Type':'application/json'},body:JSON.stringify({accountId:'8a0a0000-0000-4000-8000-000000000001'})})).status).toBe(200);
  expect(calls).toEqual([['GET','accounts'],['POST','accounts/invitation',{accountId:'8a0a0000-0000-4000-8000-000000000001'}]]);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
