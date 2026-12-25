import {afterEach,expect,it} from 'vitest';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {createServer,type Server} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
// @ts-ignore Native Node deployment utility.
import {packageLocalChatPlugin} from '../scripts/package-local-chat-plugin.mjs';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
async function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'butler-local-plugin-'))),host=join(root,'host'),data=join(host,'.local/development'),output=join(root,'package');
 for(const p of [join(host,'dist/server/server/orchestration'),join(data,'gpt-plans')])mkdirSync(p,{recursive:true,mode:0o700});
 const credential=join(data,'gpt-plans/gpt-plan-connection.json'),entry=join(host,'dist/server/server/orchestration/gpt-plan-mcp-entry.js');
 writeFileSync(credential,JSON.stringify({token:'private-token-not-for-packaging'}),{mode:0o600});
 writeFileSync(entry,'// built MCP program supplied by the selected host\n');
 writeFileSync(join(host,'dist/server/release-info.json'),JSON.stringify({application:'mac-butler',channel:'development',buildId:'development-fixture',revision:'a'.repeat(40)}));
 const requests:string[]=[];let port=0;const config={command:process.execPath,args:[] as string[]};
 const caps={enabled:true,canConfigure:true,scope:{text:true,profileIds:['allowed'],maxTasksPerDay:5},expiresAt:Date.now()+60000,mcpConfig:{mcpServers:{'mac-butler-dsh':config}}};
 const server:Server=createServer((req,res)=>{requests.push(req.method+' '+req.url);res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.url==='/api/health'?{app:'mac-butler',mode:'local'}:caps));});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));port=(server.address() as {port:number}).port;
 config.args=[entry,String(port),credential];
 const identity={root:host,entry:join(host,'dist/server/server/index.js'),port,node:process.execPath};
 const saveIdentity=()=>writeFileSync(join(data,'server-process.json'),JSON.stringify(identity),{mode:0o600});saveIdentity();
 cleanup.push(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(root,{recursive:true,force:true});});
 return {root,host,data,output,credential,entry,caps,identity,saveIdentity,requests,run:()=>packageLocalChatPlugin({hostRoot:host,dataDir:data,output})};
}
it('packages the selected running host without copying its grant or changing task/settings state',async()=>{
 const f=await fixture(),before=readFileSync(f.credential),r=await f.run();
 expect(r.localOnly).toBe(true);expect(readFileSync(f.credential)).toEqual(before);
 expect(f.requests.sort()).toEqual(['GET /api/health','GET /api/orchestration/plans/capabilities']);
 const plugin=join(f.output,'plugins/mac-butler-local');
 const mcp=JSON.parse(readFileSync(join(plugin,'.mcp.json'),'utf8')).mcpServers['mac-butler-local'];
 expect(mcp.args).toEqual(['${PLUGIN_ROOT}/server/index.mjs',String(f.identity.port),f.credential]);
 expect(mcp).not.toHaveProperty('url');expect(JSON.stringify(mcp)).not.toContain('private-token');
 expect(readFileSync(join(plugin,'server/index.mjs'))).toEqual(readFileSync(f.entry));
 const manifest=JSON.parse(readFileSync(join(plugin,'.codex-plugin/plugin.json'),'utf8'));
 expect(manifest.requires_local_executor).toBe(true);
 expect(JSON.parse(readFileSync(join(f.output,'provenance.json'),'utf8')).scope).toEqual(f.caps.scope);
 await expect(f.run()).rejects.toThrow('Output already exists');
});
it('refuses disabled authorization without enabling it or writing a package',async()=>{
 const f=await fixture();f.caps.enabled=false;
 await expect(f.run()).rejects.toThrow('Existing local execution authorization');expect(existsSync(f.output)).toBe(false);
});
it('preserves a dangling output link instead of replacing it with a package',async()=>{
 const f=await fixture();symlinkSync(join(f.root,'missing'),f.output);
 await expect(f.run()).rejects.toThrow('Output already exists');expect(f.requests).toEqual([]);
});
it('rejects a different running root or an MCP connection pointing at another data directory',async()=>{
 const f=await fixture();f.identity.root=join(f.root,'other');f.saveIdentity();
 await expect(f.run()).rejects.toThrow('identity does not match');expect(f.requests).toEqual([]);
 f.identity.root=f.host;f.saveIdentity();f.caps.mcpConfig.mcpServers['mac-butler-dsh'].args[2]=join(f.root,'other-credential');
 await expect(f.run()).rejects.toThrow('MCP configuration does not match');expect(existsSync(f.output)).toBe(false);
});
it('rejects unsafe or linked credentials without including them in a package',async()=>{
 const f=await fixture();chmodSync(f.credential,0o644);
 await expect(f.run()).rejects.toThrow('Unsafe private configuration');
 rmSync(f.credential);const other=join(f.root,'other.json');writeFileSync(other,'{}',{mode:0o600});symlinkSync(other,f.credential);
 await expect(f.run()).rejects.toThrow();expect(existsSync(f.output)).toBe(false);expect(f.requests).toEqual([]);
});
