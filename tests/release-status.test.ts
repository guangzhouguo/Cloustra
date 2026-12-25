import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import express from 'express';
import {DeveloperVersions,readBuildInfo,readReleaseInfo} from '../src/server/developer-versions';
import {developerRoutes} from '../src/server/developer-routes';
import type {ComputerAccess} from '../src/server/computer-access';

it('keeps the running backend identity when frontend and on-disk server metadata are replaced',async()=>{
 const root=mkdtempSync(join(tmpdir(),'butler-release-status-')),client=join(root,'dist/client'),backend=join(root,'dist/server');
 mkdirSync(client,{recursive:true});mkdirSync(backend,{recursive:true});
 const build={format:1,application:'mac-butler',version:'1.2.3',buildId:'server-old',builtAt:'2026-10-15T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1};
 const release={...build,channel:'stable',tag:'v1.2.3'};
 writeFileSync(join(backend,'release-info.json'),JSON.stringify(release));
 const app=express();app.use((_req,res,next)=>{res.locals.accessMode='local';next();});
 app.use(developerRoutes(new DeveloperVersions({projectRoot:root,dataDir:join(root,'data')}),{status:()=>({})} as unknown as ComputerAccess));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 try{
  writeFileSync(join(client,'build-info.json'),JSON.stringify({...build,buildId:'frontend-new'}));
  writeFileSync(join(backend,'release-info.json'),JSON.stringify({...release,buildId:'backend-new'}));
  const address=server.address();if(!address||typeof address==='string')throw Error('no address');
  const status=await (await fetch(`http://127.0.0.1:${address.port}/status`)).json();
  expect(status).toMatchObject({running:{buildId:'server-old'},installed:{buildId:'frontend-new'},channels:{running:{channel:'stable',buildId:'server-old'},installed:null}});
  expect(readBuildInfo(client)?.buildId).toBe('frontend-new');expect(readReleaseInfo(client)).toBeNull();
 }finally{await new Promise<void>(done=>server.close(()=>done()));rmSync(root,{recursive:true,force:true});}
});
