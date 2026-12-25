import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it} from 'vitest';
import {fetchDesktopModule,type DesktopModuleOffer} from '../src/server/desktop-module-update.js';

const origin='https://updates.test',basePath='/computers/11111111-1111-4111-8111-111111111111',secret='s'.repeat(43);
const token='module.'+'g'.repeat(43),payload=Uint8Array.from([1,0,254,255,66]);
const offer:DesktopModuleOffer={version:'1.2.10',buildId:'development-next',channel:'development',platform:'darwin',arch:'arm64',
 fromBuildId:'development-installed',name:'Mac-1.2.10.cloustra-update',size:payload.length,sha256:createHash('sha256').update(payload).digest('hex')};
const grant=(update:unknown=offer,key=token,expiresAt=Date.now()+60_000)=>Response.json({update,token:key,expiresAt});
const asset=origin+'/api/hub/updates/development/modules/'+offer.name;
const roots:string[]=[];
afterEach(()=>{for(const dir of roots.splice(0))rmSync(dir,{recursive:true,force:true});});

function fixture(release={},connection:{origin:string;secret:string;basePath?:string}|null={origin,basePath,secret}){
 const projectRoot=mkdtempSync(join(tmpdir(),'desktop-module-'));roots.push(projectRoot);
 const dir=join(projectRoot,'dist/server');mkdirSync(dir,{recursive:true});
 writeFileSync(join(dir,'release-info.json'),JSON.stringify({format:1,application:'mac-butler',channel:'development',version:'1.2.9',tag:null,
  buildId:offer.fromBuildId,builtAt:'2026-12-24T00:00:00.000Z',apiVersion:1,revision:'1234567',...release}));
 const queue:Array<Response|Error>=[],calls:Array<{url:string;method?:string;auth:string|null;redirect?:string;signal?:AbortSignal|null;body:unknown}>=[];
 const fetch:typeof globalThis.fetch=async(input,init)=>{
  calls.push({url:String(input),method:init?.method,auth:new Headers(init?.headers).get('Authorization'),redirect:init?.redirect,signal:init?.signal,body:init?.body});
  const response=queue.shift();if(!response)throw Error('unexpected network call');if(response instanceof Error)throw response;return response;
 };
 return {calls,queue,options:{projectRoot,connector:()=>connection,platform:'darwin',arch:'arm64',fetch}};
}

it('returns just the higher numeric offer, then obtains a fresh grant on confirmation and verifies the exact bytes',async()=>{
 const {options,calls,queue}=fixture();
 queue.push(grant(offer,'check.'+'a'.repeat(43)),grant(),new Response(payload));
 const checked=await fetchDesktopModule(options);
 expect(checked).toEqual({update:offer});
 expect(calls).toHaveLength(1);
 expect(calls[0]).toMatchObject({url:origin+basePath+'/api/hub/updates/module?channel=development&platform=darwin&arch=arm64&fromBuildId=development-installed',
  auth:'Bearer '+secret,method:'POST',body:'{}',redirect:'error'});
 expect(await fetchDesktopModule(options,checked.update!)).toEqual({update:offer,bytes:Buffer.from(payload)});
 expect(calls.map(c=>[c.url,c.auth])).toEqual([[calls[0].url,'Bearer '+secret],[calls[0].url,'Bearer '+secret],[asset,'Bearer '+token]]);
 expect(calls[2]).toMatchObject({method:'GET',redirect:'manual'});
 expect(calls.every(c=>c.signal instanceof AbortSignal)).toBe(true);
});

it.each(['objects.githubusercontent.com','release-assets.githubusercontent.com'])('does not forward either credential to %s',async host=>{
 const {options,calls,queue}=fixture({}, {origin,secret});
 const update={...offer,platform:'linux',arch:'x64'} as const,url='https://'+host+'/blob?test=1';
 queue.push(grant(update),Response.redirect(url),new Response(payload));
 expect((await fetchDesktopModule({...options,platform:'linux',arch:'x64'},update)).bytes).toEqual(Buffer.from(payload));
 expect(calls[0].url).toBe(origin+'/api/hub/updates/module?channel=development&platform=linux&arch=x64&fromBuildId=development-installed');
 expect(calls[2]).toMatchObject({url,auth:null,redirect:'error'});
 expect(calls[2].signal).toBeInstanceOf(AbortSignal);
});

it('leaves stable and Windows installations with their own updaters and rejects missing credentials without a request',async()=>{
 const stable=fixture({channel:'stable',tag:'v1.2.9',buildId:'stable-installed'}),win=fixture(),missing=fixture({},null);
 expect(await fetchDesktopModule(stable.options)).toEqual({update:null});
 expect(await fetchDesktopModule({...win.options,platform:'win32'})).toEqual({update:null});
 await expect(fetchDesktopModule(missing.options)).rejects.toMatchObject({status:409});
 expect([...stable.calls,...win.calls,...missing.calls]).toHaveLength(0);
});

it.each([[403,403],[404,501],[405,501],[502,503]])('classifies update service failure %i without exposing upstream details',async(status,localStatus)=>{
 const {options,queue}=fixture();
 queue.push(new Response('private '+token,{status}));
 await expect(fetchDesktopModule(options)).rejects.toMatchObject({status:localStatus,message:expect.not.stringContaining(token)});
});

it('never downgrades, reinstalls the same build, or installs a revoked offer',async()=>{
 const {options,calls,queue}=fixture();
 queue.push(Response.json({update:null}),grant({...offer,version:'1.2.9'}),grant({...offer,version:'1.1.99'}),grant({...offer,buildId:offer.fromBuildId}),Response.json({update:null}));
 for(let i=0;i<4;i++)expect(await fetchDesktopModule(options)).toEqual({update:null});
 await expect(fetchDesktopModule(options,offer)).rejects.toMatchObject({status:409});
 expect(calls).toHaveLength(5);
});

it.each([{version:'1.3.1'},{buildId:'development-other'},{name:'another.cloustra-update'},{size:4},{sha256:'0'.repeat(64)},
 {platform:'linux'},{arch:'x64'},{fromBuildId:'development-other'}])('rejects a changed or incompatible offer before requesting bytes (%o)',async change=>{
 const {options,calls,queue}=fixture();
 queue.push(grant({...offer,...change}));
 await expect(fetchDesktopModule(options,offer)).rejects.toMatchObject({status:409});
 expect(calls).toHaveLength(1);
});

it('rejects invalid grants, non-release versions, oversized assets, hostile paths, and hub redirects',async()=>{
 const {options,calls,queue}=fixture();
 const invalid=[{version:'1.2.10-rc'},{name:'../bad.cloustra-update'},{name:'wrong.dmg'},{size:64*1024*1024+1},{channel:'stable'},{buildId:'stable-001'}];
 queue.push(...invalid.map(fields=>grant({...offer,...fields})),grant(offer,token,Date.now()-1),grant(offer,token,Date.now()+3600_000),
  grant(offer,'bad\nheader'),new Response(' '.repeat(70_000)+'{"update":null}'),Response.redirect('https://example.org'));
 const count=queue.length;
 for(let i=0;i<count;i++)await expect(fetchDesktopModule(options)).rejects.toMatchObject({status:503});
 expect(calls).toHaveLength(count);
});

it.each(['http://objects.githubusercontent.com/file','https://objects.githubusercontent.com.bad.test/file',
 'https://user@objects.githubusercontent.com/file','https://objects.githubusercontent.com:8443/file','https://objects.githubusercontent.com/file#link'])('never fetches unapproved redirect %s',async url=>{
 const {options,calls,queue}=fixture();
 queue.push(grant(),Response.redirect(url));
 await expect(fetchDesktopModule(options,offer)).rejects.toMatchObject({status:503});
 expect(calls).toHaveLength(2);
});

it('rejects truncated, surplus, inconsistent and wrong-digest streams without leaking request errors',async()=>{
 const {options,queue}=fixture();
 for(const response of [new Response(payload.slice(0,-1)),new Response('longer'),new Response(payload,{headers:{'content-length':'42'}}),
  new Response('other'),new Response(payload,{status:206}),new Error('private-url '+token+' '+secret)]){
  queue.push(grant(),response);
  await expect(fetchDesktopModule(options,offer)).rejects.toMatchObject({status:503,message:expect.not.stringMatching(/private-url|module\.|s{43}/)});
 }
});
