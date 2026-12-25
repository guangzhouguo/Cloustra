import {afterEach, describe, expect, it} from 'vitest';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {runRelay, isDesktopServerInvocation} from './codex-desktop-relay.mjs';

const cleanups=[];
afterEach(async()=>{for(const fn of cleanups.splice(0).reverse())await fn();});
const until=async(fn)=>{for(let i=0;i<200;i++){const value=await fn();if(value)return value;await new Promise(r=>setTimeout(r,10));}throw Error('fixture timeout');};

async function fixture({reject=false, home='/tmp/fixture-codex'}={}){
 const dir=await mkdtemp(join(tmpdir(),'butler-native-relay-'));
 cleanups.push(()=>rm(dir,{recursive:true,force:true}));
 const cli=join(dir,'fixture.mjs');
 await writeFile(cli,`import {WebSocketServer} from ${JSON.stringify(new URL('../node_modules/ws/wrapper.mjs',import.meta.url).href)};
 const endpoint=new URL(process.argv[process.argv.indexOf('--listen')+1]);
 const wss=new WebSocketServer({host:endpoint.hostname,port:Number(endpoint.port),verifyClient:({origin},done)=>done(!origin,403)});
 wss.on('connection',s=>s.on('message',b=>{const m=JSON.parse(b); if(m.id!==undefined)s.send(JSON.stringify({id:m.id,result:m.method==='initialize'?{codexHome:${JSON.stringify(home)},userAgent:'fixture/current-version'}:{echo:m.params,pid:process.pid}}));}));
 ${reject?"process.exit(2);":''}
 `);
 const input=new PassThrough(),output=new PassThrough();let text='';output.on('data',b=>text+=b);
 const desktop={pid:process.ppid,startTime:'Wed Oct 14 00:00:00 2026',executable:'/Applications/ChatGPT.app/Contents/MacOS/ChatGPT'};
 const running=runRelay({executable:process.execPath,args:[cli],dataDir:dir,codexHome:home,desktop,input,output,stderr:'ignore',startupTimeoutMs:600});
 const relay=await running;
 if(relay)cleanups.push(()=>relay.close());
 return{dir,input,relay,get messages(){return text.trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));}};
}

describe('desktop-owned shared transport',()=>{
 it('wraps only the desktop app-server, not CLI tasks, daemon management or remote executors',()=>{
  expect(isDesktopServerInvocation(['-c','features.code_mode_host=true','app-server','--analytics-default-enabled'])).toBe(true);
  for(const args of [['--version'],['exec','app-server'],['app-server','proxy'],['app-server','daemon','start'],['app-server','--help'],['app-server','--listen','ws://127.0.0.1:5555'],['exec-server','--remote','https://example.invalid']])expect(isDesktopServerInvocation(args)).toBe(false);
 });
 it('leaves startup OAuth and sign-out helpers on their original stdio transport',()=>{
  for(const mode of ['--startup-oauth','--startup-sign-out','--print-startup-config']){
   expect(isDesktopServerInvocation(['-c','features.code_mode_host=true','app-server',mode,'--startup-client-info','{"name":"codex_desktop"}'])).toBe(false);
  }
 });
 it('forwards the native handshake, replies and notifications unchanged, publishes only after initialization',async()=>{
  const f=await fixture();expect(f.relay).toBeTruthy();
  await expect(readFile(join(f.dir,'codex-bridge.json'))).rejects.toMatchObject({code:'ENOENT'});
  f.input.write(JSON.stringify({id:1,method:'initialize',params:{clientInfo:{name:'desktop'},capabilities:{experimentalApi:true}}})+'\n');
  await until(()=>f.messages.length===1);
  expect(f.messages[0].result.codexHome).toBe('/tmp/fixture-codex');
  const config=await until(async()=>{try{return JSON.parse(await readFile(join(f.dir,'codex-bridge.json'),'utf8'));}catch{return null;}});
  expect(config.version).toBe(2);expect(config.relay.pid).toBe(process.pid);expect(config.server.pid).toBe(f.relay.pid);
  f.input.write('{"method":"initialized"}\n{"id":2,"method":"fixture/read","params":{"threadId":"original"}}\n');
  await until(()=>f.messages.length===2);
  expect(f.messages[1]).toEqual({id:2,result:{echo:{threadId:'original'},pid:f.relay.pid}});
  f.input.end();await f.relay.done;
  expect(JSON.parse(await readFile(join(f.dir,'codex-bridge.json'),'utf8')).server.pid).toBe(f.relay.pid);
  expect(()=>process.kill(f.relay.pid,0)).toThrow();
 });
 it('does not erase the next runtime record when an older relay exits',async()=>{
  const f=await fixture();
  f.input.write('{"id":1,"method":"initialize"}\n');
  await until(async()=>{try{await readFile(join(f.dir,'codex-bridge.json'));return true;}catch{return false;}});
  const next={version:2,server:{pid:999999,startTime:'next runtime'}};
  await writeFile(join(f.dir,'codex-bridge.json'),JSON.stringify(next));
  f.input.end();await f.relay.done;
  expect(JSON.parse(await readFile(join(f.dir,'codex-bridge.json'),'utf8'))).toEqual(next);
 });
 it('leaves stdin untouched for normal desktop fallback if sharing cannot start',async()=>{
  const f=await fixture({reject:true});expect(f.relay).toBeNull();
  f.input.write('still available');expect(f.input.read().toString()).toBe('still available');
 });
 it('new launches use a fresh server and fresh process identity rather than pinned version metadata',async()=>{
  const first=await fixture();first.input.end();await first.relay.done;
  const next=await fixture();expect(next.relay.pid).not.toBe(first.relay.pid);
 });
});
