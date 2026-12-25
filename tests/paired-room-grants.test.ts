import {createServer,request as httpRequest,type Server} from 'node:http';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,expect,it} from 'vitest';
import {PublicAccess,markPublicRequest} from '../src/server/public-access';
import {MobileAccess} from '../src/server/mobile-access';

const origin='https://paired.example';
const owner='00000000-0000-4000-8000-000000000001',source='00000000-0000-4000-8000-000000000002',target='00000000-0000-4000-8000-000000000003';
const identity={ownerAccountId:owner,sourceHostId:source,targetHostId:target,sourcePairingHash:'a'.repeat(64)};
const input={...identity,deviceName:'Paired source'};
const cookie=(token:string)=>'__Host-butler-paired-room='+token;
const cleanup:Array<()=>void|Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
function directory(){const dir=mkdtempSync(join(tmpdir(),'cloustra-paired-room-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));return dir;}
function fixture(){
 const dataDir=directory();let clock=Date.parse('2026-11-18T00:00:00Z');const now=()=>clock;
 return {access:new PublicAccess({dataDir,origin,basePath:'/computers/'+target,now}),dataDir,now,advance:(ms:number)=>{clock+=ms;}};
}
function supported(access:PublicAccess){expect(access.pairedRoomGrant).toBeTypeOf('function');return access;}

it('creates a separate scoped room principal without persisting credentials or granting ordinary access',()=>{
 const f=fixture(),access=supported(f.access),before=readFileSync(join(f.dataDir,'public-access.json'),'utf8');
 const result=access.pairedRoomGrant(input),session=access.getPairedRoomSession(cookie(result.token));
 expect(result).toEqual({token:expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),expiresAt:f.now()+120_000});
 expect(session).toMatchObject({id:expect.stringMatching(/^[a-f0-9-]{36}$/),deviceName:'Paired source',expiresAt:'2026-11-18T00:02:00.000Z',csrfToken:expect.any(String),pairedRoom:{kind:'paired-room',...identity}});
 expect(access.getActivePairedRoomSession(session!.id)).toEqual(session);
 expect(access.getSession(cookie(result.token))).toBeNull();
 expect(access.getSession('__Host-butler-public='+result.token)).toBeNull();
 expect(access.getActiveSession(session!.id)).toBeNull();expect(access.isSessionValid(session!.id)).toBe(false);
 expect(access.renewSessionCookie('__Host-butler-public='+result.token)).toBeNull();
 expect(access.listDevices()).toEqual([]);expect(access.cloudDevices()).toEqual([]);
 expect(new MobileAccess({dataDir:directory()}).getSession('__Host-butler-session='+result.token)).toBeNull();
 expect(readFileSync(join(f.dataDir,'public-access.json'),'utf8')).toBe(before);
});

it('keeps principal IDs stable while revoked, expired and restarted grants require a new token',()=>{
 const f=fixture(),access=supported(f.access),first=access.pairedRoomGrant(input),session=access.getPairedRoomSession(cookie(first.token))!;
 f.advance(60_000);const renewed=access.pairedRoomGrant({...input,deviceName:'Renamed source'});
 expect(renewed.token).toBe(first.token);expect(renewed.expiresAt).toBe(f.now()+120_000);
 expect(access.getPairedRoomSession(cookie(first.token))?.id).toBe(session.id);
 access.revokePairedRoomGrant(identity);expect(access.getPairedRoomSession(cookie(first.token))).toBeNull();expect(access.getActivePairedRoomSession(session.id)).toBeNull();
 const next=access.pairedRoomGrant(input);expect(next.token).not.toBe(first.token);expect(access.getPairedRoomSession(cookie(next.token))?.id).toBe(session.id);expect(access.getPairedRoomSession(cookie(first.token))).toBeNull();
 f.advance(120_000);expect(access.getPairedRoomSession(cookie(next.token))).toBeNull();expect(access.getActivePairedRoomSession(session.id)).toBeNull();
 const afterExpiry=access.pairedRoomGrant(input);expect(afterExpiry.token).not.toBe(next.token);
 const restarted=new PublicAccess({dataDir:f.dataDir,origin,basePath:'/computers/'+target,now:f.now});
 expect(restarted.getPairedRoomSession(cookie(afterExpiry.token))).toBeNull();
 const afterRestart=restarted.pairedRoomGrant(input);expect(afterRestart.token).not.toBe(afterExpiry.token);expect(restarted.getPairedRoomSession(cookie(afterRestart.token))?.id).toBe(session.id);
});

it('binds grants to exact owner, source pairing, source host and target without revoking other domains',()=>{
 const f=fixture(),access=supported(f.access),room=access.pairedRoomGrant(input),roomId=access.getPairedRoomSession(cookie(room.token))!.id;
 const legacy=access.pair(access.createInvite().token),account=access.accountGrant({accountId:owner,sessionId:source,deviceName:'Account'});
 for(const token of [legacy.token,account.token])expect(access.getPairedRoomSession(cookie(token))).toBeNull();
 const scopes=[{...identity,ownerAccountId:source},{...identity,sourceHostId:owner},{...identity,sourcePairingHash:'b'.repeat(64)}];
 for(const scope of scopes){const other=access.pairedRoomGrant({...scope,deviceName:'Other'});expect(other.token).not.toBe(room.token);expect(access.getPairedRoomSession(cookie(other.token))?.id).not.toBe(roomId);access.revokePairedRoomGrant(scope);expect(access.getPairedRoomSession(cookie(room.token))).not.toBeNull();}
 access.revokeAccountGrant({accountId:owner,sessionId:source});expect(access.getPairedRoomSession(cookie(room.token))).not.toBeNull();
 access.revokePairedRoomGrant(identity);expect(access.getSession('__Host-butler-public='+legacy.token)).not.toBeNull();
 expect(()=>access.pairedRoomGrant({...input,targetHostId:source})).toThrow();
 expect(()=>access.pairedRoomGrant({...input,targetHostId:owner})).toThrow();
 expect(()=>access.pairedRoomGrant({...input,sourcePairingHash:'not-a-hash'})).toThrow();
 expect(()=>access.pairedRoomGrant({...input,accountId:owner} as typeof input)).toThrow();
});

it('bounds independent room grants and reclaims expired capacity without evicting active grants',()=>{
 const f=fixture(),access=supported(f.access);let token='';
 for(let i=0;i<256;i++)token=access.pairedRoomGrant({...input,sourcePairingHash:i.toString(16).padStart(64,'0')}).token;
 expect(()=>access.pairedRoomGrant({...input,sourcePairingHash:'f'.repeat(64)})).toThrow(expect.objectContaining({status:429,code:'PAIRED_ROOM_GRANT_LIMIT'}));
 expect(access.getPairedRoomSession(cookie(token))).not.toBeNull();
 expect(access.accountGrant({accountId:owner,sessionId:source,deviceName:'Account'}).token).toBeTruthy();
 f.advance(120_000);expect(access.pairedRoomGrant(input).token).toBeTruthy();
});

it('rejects malformed and duplicate room cookies without accepting the ordinary cookie name',()=>{
 const access=supported(fixture().access),{token}=access.pairedRoomGrant(input);
 for(const header of [undefined,'__Host-butler-public='+token,cookie(token)+'; '+cookie(token),cookie('bad'),cookie(token)+'x','x'.repeat(8193)])expect(access.getPairedRoomSession(header)).toBeNull();
 expect(access.getPairedRoomSession('other=ignored; '+cookie(token))).not.toBeNull();
});
it('never revives an old stream after regrant and ignores delayed token-specific revocation',()=>{
 const access=supported(fixture().access),first=access.pairedRoomGrant(input),old=access.getPairedRoomSession(cookie(first.token))!;
 expect(access.getActivePairedRoomSession(old.id,old.csrfToken)).toEqual(old);
 access.revokePairedRoomGrant(identity);const second=access.pairedRoomGrant(input),current=access.getPairedRoomSession(cookie(second.token))!;
 expect(current.id).toBe(old.id);expect(current.csrfToken).not.toBe(old.csrfToken);
 expect(access.getActivePairedRoomSession(old.id,old.csrfToken)).toBeNull();
 access.revokePairedRoomGrant(identity,first.token);expect(access.getPairedRoomSession(cookie(second.token))).toEqual(current);
 access.revokePairedRoomGrant(identity,second.token);expect(access.getPairedRoomSession(cookie(second.token))).toBeNull();
});

async function endpoint(options:{marked?:boolean;ready?:boolean;config?:{origin:string;secret:string;basePath?:string};mutateDuringRead?:boolean}={}){
 const f=fixture(),mod=await import('../src/server/paired-room-grants').catch(()=>null);expect(mod?.handlePairedRoomGrant).toBeTypeOf('function');
 let current=options.config??{origin,secret:'s'.repeat(43),basePath:'/computers/'+target};
 const server=createServer((req,res)=>{if(options.marked!==false)markPublicRequest(req);if(options.mutateDuringRead)req.on('data',()=>{current={...current,secret:'r'.repeat(43)};});void mod!.handlePairedRoomGrant(req,res,{publicAccess:f.access,connector:()=>current,receiverPolicyReady:()=>options.ready!==false}).then(handled=>{if(!handled){res.writeHead(404);res.end();}});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cleanup.push(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
 return {...f,port:(server.address() as {port:number}).port};
}
function request(port:number,path:string,body:unknown,extra:Record<string,string>={},method='POST'){
 return new Promise<{status:number;data:any;headers:import('node:http').IncomingHttpHeaders}>((resolve,reject)=>{
  const serialized=JSON.stringify(body);
  const req=httpRequest({host:'127.0.0.1',port,path,method,agent:false,headers:{Host:'paired.example',Origin:origin,Authorization:'Bearer '+'s'.repeat(43),'Content-Type':'application/json','Content-Length':Buffer.byteLength(serialized),...extra}},res=>{let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>{let data;try{data=JSON.parse(text);}catch{}resolve({status:res.statusCode!,data,headers:res.headers});});});req.on('error',reject);req.end(serialized);
 });
}

it('exposes capabilities and issues/revokes only target-bound connector-authenticated room grants',async()=>{
 const f=await endpoint();
 expect(await request(f.port,'/api/paired-room-grants/capabilities',{})).toMatchObject({status:200,data:{scope:'collaboration-rooms',version:1}});
 const issued=await request(f.port,'/api/paired-room-grants',input);expect(issued.status).toBe(200);expect(Object.keys(issued.data).sort()).toEqual(['expiresAt','token']);expect(issued.headers['set-cookie']).toBeUndefined();expect(issued.headers['cache-control']).toBe('no-store');
 expect(f.access.getPairedRoomSession(cookie(issued.data.token))?.pairedRoom).toEqual({kind:'paired-room',...identity});
 expect((await request(f.port,'/api/paired-room-grants/revoke',identity)).status).toBe(200);expect(f.access.getPairedRoomSession(cookie(issued.data.token))).toBeNull();
 expect((await request(f.port,'/api/paired-room-grants',{...input,targetHostId:owner})).status).toBe(403);
 expect((await request(f.port,'/api/paired-room-grants/revoke',{...identity,targetHostId:owner})).status).toBe(403);
});

it('fails closed for unavailable receiver policy, local requests, mismatched connectors and changed auth during body read',async()=>{
 for(const options of [{ready:false},{marked:false},{config:{origin,secret:'s'.repeat(43),basePath:'/computers/'+source}},{config:{origin,secret:'s'.repeat(43)}},{mutateDuringRead:true}]){
  const f=await endpoint(options);expect((await request(f.port,'/api/paired-room-grants',input)).status).toBe(403);expect(f.access.getActivePairedRoomSession('00000000-0000-4000-8000-000000000099')).toBeNull();
 }
 const disabled=await endpoint({ready:false});expect((await request(disabled.port,'/api/paired-room-grants/capabilities',{})).status).toBe(403);
});

it('rejects alternate origins, unauthorized callers, body ambiguity, unknown fields and oversized grant bodies',async()=>{
 const f=await endpoint();
 for(const headers of [{Authorization:'Bearer '+'x'.repeat(43)},{Origin:'https://other.example'},{Host:'other.example'}] as Record<string,string>[])expect((await request(f.port,'/api/paired-room-grants',input,headers)).status).toBe(403);
 expect((await request(f.port,'/api/paired-room-grants',input,{},'GET')).status).toBe(403);
 expect((await request(f.port,'/api/paired-room-grants',input,{'Content-Type':'text/plain'})).status).toBe(415);
 expect((await request(f.port,'/api/paired-room-grants',input,{'Content-Encoding':'gzip'})).status).toBe(415);
 expect((await request(f.port,'/api/paired-room-grants',{...input,scope:'all'})).status).toBe(400);
 expect((await request(f.port,'/api/paired-room-grants/capabilities',{targetHostId:target})).status).toBe(400);
 expect((await request(f.port,'/api/paired-room-grants',{...input,deviceName:'x'.repeat(3000)})).status).toBe(413);
 expect((await request(f.port,'/api/paired-room-grants/unknown',{})).status).toBe(404);
});
