import {createServer} from 'node:http';
import express from 'express';
import {afterEach,expect,it,vi} from 'vitest';
import {paintLayeredRoutes,type LayeredPaint} from '../src/server/paint-layered';
import type {PaintSpace} from '../src/server/paint-space';
import {composePaintRegion,setToken} from '../src/client/api';
import {legacyUploadFetch} from './legacy-upload-fixture';
const id='11111111-1111-4111-8111-111111111111';
afterEach(()=>{vi.unstubAllGlobals();setToken('');});
it('uploads a bounded two-layer working PSD larger than the old flat-region limit',async()=>{
 const file=new File([new Uint8Array(25*1024*1024)],'working.psd');let size=0;
 setToken('fixture-token');vi.stubGlobal('fetch',legacyUploadFetch(async(_url:string,init:RequestInit)=>{size=(init.body as Blob).size;return Response.json({revision:'saved'});}));
 await expect(composePaintRegion(id,file)).resolves.toMatchObject({revision:'saved'});expect(size).toBe(file.size);
});
it('allows the same bounded region payload through the host HTTP parser',async()=>{
 let size=0;const host={hasRegion:async()=>true,compose:async(_id:string,bytes:Buffer)=>{size=bytes.length;return {revision:'saved'};}} as unknown as LayeredPaint;
 const app=express();app.use('/api/paint',paintLayeredRoutes(host,{} as PaintSpace));
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try{const address=server.address() as {port:number};const reply=await fetch(`http://127.0.0.1:${address.port}/api/paint/regions/${id}/compose`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:new Uint8Array(25*1024*1024)});expect(reply.status).toBe(200);expect(size).toBe(25*1024*1024);}
 finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});
