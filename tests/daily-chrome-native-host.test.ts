import {afterEach,describe,it,expect} from 'vitest';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {spawn,spawnSync} from 'node:child_process';
import {WebSocketServer} from 'ws';
import {NativeMessageDecoder,encodeNativeMessage,validateNativeConnection,runNativeHost,installNativeHost} from '../src/server/browser/daily-chrome/native-host';

const cleanup:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});

describe('Chrome native message framing',()=>{
 it('reads split headers and coalesced Unicode messages without losing bytes',()=>{
  const values:unknown[]=[],decoder=new NativeMessageDecoder(value=>values.push(value));
  // Literal native framing is independent of the encoder being tested.
  const a=Buffer.from('{"text":"中文"}'),b=Buffer.from('{"n":2}'),ha=Buffer.alloc(4),hb=Buffer.alloc(4);ha.writeUInt32LE(a.length);hb.writeUInt32LE(b.length);
  const bytes=Buffer.concat([ha,a,hb,b]);for(const byte of bytes)decoder.push(Uint8Array.of(byte));decoder.finish();
  expect(values).toEqual([{text:'中文'},{n:2}]);
 });
 it('counts UTF-8 bytes in outgoing native messages',()=>{
  const bytes=encodeNativeMessage({text:'中文'});
  expect(Buffer.from(bytes).readUInt32LE()).toBe(17);
  expect(Buffer.from(bytes).subarray(4).toString()).toBe('{"text":"中文"}');
 });
 it('rejects an oversized length immediately without waiting for its body',()=>{
  const h=Buffer.alloc(4);h.writeUInt32LE(1025);const d=new NativeMessageDecoder(()=>{},1024);
  expect(()=>d.push(h)).toThrow(/size|limit|大小/i);
 });
 it('rejects incomplete native messages at EOF',()=>{
  const d=new NativeMessageDecoder(()=>{});d.push(Uint8Array.of(4,0,0,0,123));expect(()=>d.finish()).toThrow(/incomplete|truncated|完整/i);
 });
 it('rejects malformed UTF-8 instead of replacing bytes inside a valid JSON string',()=>{
  const body=Buffer.from([123,34,97,34,58,34,255,34,125]),h=Buffer.alloc(4);h.writeUInt32LE(body.length);const d=new NativeMessageDecoder(()=>{});
  expect(()=>d.push(Buffer.concat([h,body]))).toThrow();
 });
 it('validates the calling extension and confines the native connection to loopback',()=>{
  const id='abcdefghijklmnopabcdefghijklmnop',value={version:'daily-chrome/1',endpoint:'ws://127.0.0.1:4327/api/native/daily-chrome',token:'a'.repeat(64)};
  expect(validateNativeConnection(value,'chrome-extension://'+id+'/',id).endpoint).toBe(value.endpoint);
  expect(()=>validateNativeConnection(value,'chrome-extension://'+'b'.repeat(32)+'/',id)).toThrow();
  expect(()=>validateNativeConnection({...value,endpoint:'wss://example.com/api/native/daily-chrome'},'chrome-extension://'+id+'/',id)).toThrow();
  expect(()=>validateNativeConnection({...value,endpoint:value.endpoint+'?token=private'},'chrome-extension://'+id+'/',id)).toThrow();
 });
});

describe('native host runtime and registration',()=>{
 it('relays real stdio frames and loopback websocket messages in both directions',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'daily-native-'));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
  const wss=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise<void>(r=>wss.once('listening',r));cleanup.push(async()=>{for(const s of wss.clients)s.terminate();await new Promise<void>(r=>wss.close(()=>r()));});
  const config=join(dir,'connection.json'),token='a'.repeat(64),extensionId='abcdefghijklmnopabcdefghijklmnop',epoch='2121b12a-1067-4025-88e2-609199433960';
  await writeFile(config,JSON.stringify({version:'daily-chrome/1',endpoint:'ws://127.0.0.1:'+(wss.address() as {port:number}).port+'/api/native/daily-chrome',token}),{mode:0o600});
  const input=new PassThrough(),output=new PassThrough(),messages:unknown[]=[],fromChrome:unknown[]=[];let authorized=false;
  output.on('data',bytes=>decoder.push(bytes));const decoder=new NativeMessageDecoder(value=>messages.push(value));
  wss.on('connection',(socket,req)=>{authorized=req.headers.authorization==='Bearer '+token&&req.headers.origin===undefined;socket.on('message',raw=>fromChrome.push(JSON.parse(raw.toString())));socket.send(JSON.stringify({type:'request',version:'daily-chrome/1',epoch,sourceId:'3c26603d-066e-4673-87be-2a31e90d7f4f',requestId:'15d58403-0db7-4a4c-98b6-1d91824b7bae',command:{kind:'reload'}}));});
  const host=await runNativeHost({configPath:config,origin:'chrome-extension://'+extensionId+'/',extensionId,input,output});cleanup.push(async()=>{host.close();await host.closed;});
  input.write(encodeNativeMessage({type:'hello',version:'daily-chrome/1',epoch,extensionId,chromeVersion:'143',capabilities:{networkStream:true},sources:[]}));
  await expect.poll(()=>messages.length).toBe(1);await expect.poll(()=>fromChrome.length).toBe(1);expect(authorized).toBe(true);expect((messages[0] as {command:{kind:string}}).command.kind).toBe('reload');expect((fromChrome[0] as {type:string}).type).toBe('hello');
 });
 it('does not read a connection secret for an unregistered extension caller',async()=>{
  const extensionId='abcdefghijklmnopabcdefghijklmnop';
  await expect(runNativeHost({configPath:'/must-not-be-read',origin:'chrome-extension://'+'b'.repeat(32)+'/',extensionId,input:new PassThrough(),output:new PassThrough()})).rejects.toThrow(/origin|registered/i);
 });
 it.each(['darwin','linux'] as const)('backs up registration, pins one extension and preserves credentials on %s',async platform=>{
  const dir=await mkdtemp(join(tmpdir(),"daily-install-'quote-"));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
  const home=join(dir,'home'),dataDir=join(dir,'data'),entry=join(dir,'native-entry.js'),extensionId='abcdefghijklmnopabcdefghijklmnop';await mkdir(dataDir,{recursive:true});await writeFile(entry,'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
  const secret=join(dataDir,'daily-chrome-native.json');await writeFile(secret,'original-private-configuration',{mode:0o600});
  const manifest=join(home,platform==='linux'?'.config/google-chrome/NativeMessagingHosts/com.mac_butler.daily_chrome.json':'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.mac_butler.daily_chrome.json');await mkdir(join(manifest,'..'),{recursive:true});await writeFile(manifest,'{"previous":true}',{mode:0o600});
  const installed=await installNativeHost({home,dataDir,node:process.execPath,entry,extensionId,platform});const value=JSON.parse(await readFile(manifest,'utf8'));
  expect(value.allowed_origins).toEqual(['chrome-extension://'+extensionId+'/']);expect(value.type).toBe('stdio');expect(value.path).toBe(installed.launcherPath);expect(await readFile(installed.backupPath!,'utf8')).toBe('{"previous":true}');expect(await readFile(secret,'utf8')).toBe('original-private-configuration');
  const launcher=await readFile(installed.launcherPath,'utf8');expect(launcher).not.toContain('original-private-configuration');
  const executed=spawnSync(installed.launcherPath,['chrome-extension://'+extensionId+'/'],{encoding:'utf8'});expect(executed.status).toBe(0);expect(JSON.parse(executed.stdout)).toEqual(['--config',secret,'--extension',extensionId,'chrome-extension://'+extensionId+'/']);
 });
 it('exits the actual native child when the backend disconnects even while Chrome keeps stdin open',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'daily-native-child-'));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
  const wss=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise<void>(r=>wss.once('listening',r));cleanup.push(async()=>{for(const s of wss.clients)s.terminate();await new Promise<void>(r=>wss.close(()=>r()));});
  const config=join(dir,'connection.json'),extensionId='abcdefghijklmnopabcdefghijklmnop';await writeFile(config,JSON.stringify({version:'daily-chrome/1',endpoint:'ws://127.0.0.1:'+(wss.address() as {port:number}).port+'/api/native/daily-chrome',token:'a'.repeat(64)}),{mode:0o600});
  wss.on('connection',socket=>socket.once('message',()=>socket.close()));
  const child=spawn(process.execPath,['--import','tsx','src/server/browser/daily-chrome/native-host-entry.ts','--config',config,'--extension',extensionId,'chrome-extension://'+extensionId+'/'],{stdio:'pipe'});cleanup.push(async()=>{child.stdin.destroy();if(child.exitCode===null)child.kill();});child.stderr.resume();child.stdout.resume();
  child.stdin.write(encodeNativeMessage({type:'hello',version:'daily-chrome/1',epoch:'2121b12a-1067-4025-88e2-609199433960',extensionId,chromeVersion:'143',capabilities:{networkStream:true},sources:[]}));
  await expect.poll(()=>child.exitCode,{timeout:3000}).not.toBeNull();expect(child.exitCode).toBe(0);
 });
});
