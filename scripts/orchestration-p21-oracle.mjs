/** Host-side independent HTTP checks, outside the Worker sandbox. Never changes a task tree.
 * Frozen tests use a transport stub. This verifier runs the real network policy and HTTP
 * implementation with independently generated literal filename cases over loopback. */
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {stripTypeScriptTypes} from 'node:module';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
export async function verifyRemoteFiles(tree,out){
 if(existsSync(out))throw Error('P21_FRESH_ORACLE_OUTPUT_REQUIRED');mkdirSync(out,{recursive:true,mode:0o700});
 const sources=['src/shared/remote-file-links.ts','src/server/uw/remote-files.ts','src/server/browser/network.ts','src/server/browser/upstream.ts'];const hashes={};
 for(const [i,p] of sources.entries()){
  const bytes=readFileSync(join(i<2?tree:root,p));hashes[p]=createHash('sha256').update(bytes).digest('hex');
  const f=join(out,p.replace(/\.ts$/,'.js'));mkdirSync(dirname(f),{recursive:true,mode:0o700});
  const compiled=stripTypeScriptTypes(bytes.toString('utf8'),{mode:'transform'});
  writeFileSync(f,compiled,{mode:0o600});
 }
 writeFileSync(join(out,'package.json'),'{"type":"module"}',{mode:0o600});
 const {downloadRemoteFile}=await import(pathToFileURL(join(out,'src/server/uw/remote-files.js')));
 const {looksLikeRemoteFile}=await import(pathToFileURL(join(out,'src/shared/remote-file-links.js')));
 const {BrowserNetworkPolicy}=await import(pathToFileURL(join(out,'src/server/browser/network.js')));
 const cases=[],requests=[],bytes=Buffer.from('P21 exact bytes\0\u4e2d\n');let checks=0;
 for(const name of ['100%.pdf','bad%ZZ.pdf','report%20final.pdf','literal%2Fnotes.txt','literal%5Cnotes.txt','%E4%B8%AD.txt','报告 100%.pdf','plus+percent%.csv','literal%00.txt','a%2520b.docx']){
  for(const kind of ['query','plain','extended','path']){
   // node:http plain headers are Latin-1. Unicode cases use query/path/RFC5987.
   if(kind==='plain'&&/[^\x00-\xff]/.test(name))continue;
   cases.push({kind,name});
  }
 }
 let privateHits=0;
 const privateServer=createServer((_req,res)=>{privateHits++;res.end('private sentinel');});
 await new Promise(done=>privateServer.listen(0,'127.0.0.1',done));
 const privateOrigin='http://127.0.0.1:'+privateServer.address().port;
 const server=createServer((req,res)=>{
  requests.push({url:req.url,cookie:req.headers.cookie,authorization:req.headers.authorization});
  const url=new URL(req.url,'http://localhost'),i=Number(url.searchParams.get('case')),c=cases[i];
  if(url.pathname==='/redirect'){res.writeHead(302,{location:privateOrigin+'/secret'});res.end();return;}
  res.setHeader('Content-Type','application/octet-stream');
  if(c.kind==='plain')res.setHeader('Content-Disposition',`attachment; filename="${c.name}"`);
  if(c.kind==='extended')res.setHeader('Content-Disposition',`attachment; filename="fallback.txt"; filename*=UTF-8''${encodeURIComponent(c.name)}`);
  res.end(bytes);
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));const origin='http://127.0.0.1:'+server.address().port,policy=new BrowserNetworkPolicy([origin]);
 let failure=null;
 try{
  for(const [i,c] of cases.entries()){
   const path=c.kind==='path'?'/'+encodeURIComponent(c.name):'/download',url=origin+path+'?case='+i+(c.kind==='query'?'&filename='+encodeURIComponent(c.name):'');
   const result=await downloadRemoteFile(url,policy);assert.equal(result.name,c.name);checks++;assert.deepEqual(result.bytes,bytes);checks++;
   if(c.kind==='path'||c.kind==='query'){assert.equal(looksLikeRemoteFile(url),true);checks++;}
  }
  await assert.rejects(downloadRemoteFile(origin+'/redirect',policy),error=>/公网|内网/.test(error.message));checks++;
  assert.equal(privateHits,0);checks++;
  assert(requests.every(r=>r.cookie===undefined&&r.authorization===undefined));checks++;
 }catch(e){failure={message:e.message,stack:e.stack};throw e;}
 finally{
  policy.close();server.closeAllConnections();privateServer.closeAllConnections();await Promise.all([new Promise(done=>server.close(done)),new Promise(done=>privateServer.close(done))]);
  writeFileSync(join(out,'result.json'),JSON.stringify({passed:!failure,checks,cases,requests,privateHits,sourceSha256:hashes,failure,limitations:'Local real HTTP and actual network policy; not an internet download, browser UI or TypeScript typecheck.'},null,2)+'\n',{mode:0o600});
 }
 return {passed:true,checks,cases:cases.length,sourceSha256:hashes};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const a=process.argv.slice(2),get=k=>a[a.indexOf(k)+1];if(!a.includes('--tree')||!a.includes('--out'))throw Error('Usage: --tree FINAL_MAIN_TREE --out FRESH_PRIVATE_DIRECTORY');
 console.log(JSON.stringify(await verifyRemoteFiles(resolve(get('--tree')),resolve(get('--out')))));
}
