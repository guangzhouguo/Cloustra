import {afterEach,expect,it} from 'vitest';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {BrowserNetworkPolicy} from '../src/server/browser/network';
import {downloadRemoteFile} from '../src/server/uw/remote-files';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
async function serve(handler:(request:IncomingMessage,response:ServerResponse)=>void){
  const server=createServer(handler);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));});
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  return {origin,policy:new BrowserNetworkPolicy([origin])};
}

it('downloads exact file bytes and a UTF-8 filename through redirects without sending credentials',async()=>{
  const bytes=Buffer.from('文件链接测试\n'),requests:IncomingMessage[]=[];
  const f=await serve((req,res)=>{requests.push(req);if(req.url==='/start'){res.writeHead(302,{location:'/download'});res.end();return;}
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''%E8%AF%B4%E6%98%8E.txt"});res.end(bytes);});
  expect(await downloadRemoteFile(f.origin+'/start',f.policy)).toEqual({bytes,name:'说明.txt'});
  expect(requests).toHaveLength(2);
  for(const req of requests){expect(req.headers.cookie).toBeUndefined();expect(req.headers.authorization).toBeUndefined();}
});

it('gives an extensionless PDF response a previewable filename without altering the bytes',async()=>{
  const bytes=Buffer.from('%PDF-1.7\nfixture');
  const f=await serve((_request,response)=>{response.setHeader('Content-Type','application/pdf');response.end(bytes);});
  expect(await downloadRemoteFile(f.origin+'/pdf/2401.01234#page=19',f.policy)).toEqual({bytes,name:'2401.01234.pdf'});
});

it('checks every redirect before accessing a private destination',async()=>{
  let privateHits=0;const privateServer=await serve((_req,res)=>{privateHits++;res.end('private');});
  const f=await serve((_req,res)=>{res.writeHead(302,{location:privateServer.origin+'/secret.txt'});res.end();});
  await expect(downloadRemoteFile(f.origin+'/start',f.policy)).rejects.toThrow(/公网|内网/);
  expect(privateHits).toBe(0);
});

it.each(['http://127.0.0.1/a.txt','http://169.254.169.254/a.txt','http://[::1]/a.txt','file:///etc/passwd','https://user:password@example.com/a.txt'])('rejects unsafe file source %s',async url=>{
  await expect(downloadRemoteFile(url)).rejects.toThrow();
});

it('rejects an HTML landing page but permits an explicitly downloaded HTML file',async()=>{
  const f=await serve((req,res)=>{res.setHeader('Content-Type','text/html');if(req.url==='/file')res.setHeader('Content-Disposition','attachment; filename="page.html"');res.end('<html>page</html>');});
  await expect(downloadRemoteFile(f.origin+'/login',f.policy)).rejects.toMatchObject({status:415});
  expect(await downloadRemoteFile(f.origin+'/file',f.policy)).toEqual({name:'page.html',bytes:Buffer.from('<html>page</html>')});
});

it('rejects oversized files, login-only links, incomplete responses and redirect loops',async()=>{
  const f=await serve((req,res)=>{
    if(req.url==='/large'){res.writeHead(200,{'Content-Length':String(50*1024*1024+1)});res.end();}
    else if(req.url==='/login'){res.writeHead(403);res.end();}
    else if(req.url==='/partial'){res.writeHead(206);res.end('partial');}
    else {res.writeHead(302,{location:'/loop'});res.end();}
  });
  for(const [path,status] of [['/large',413],['/login',403],['/partial',502],['/loop',502]] as const)
    await expect(downloadRemoteFile(f.origin+path,f.policy)).rejects.toMatchObject({status});
});

it('bounds a stalled download and sanitizes a server-provided filename',async()=>{
  const f=await serve((req,res)=>{if(req.url==='/stall')return;res.writeHead(200,{'Content-Type':'text/plain','Content-Disposition':'attachment; filename="../../notes.txt"'});res.end('test');});
  await expect(downloadRemoteFile(f.origin+'/stall',f.policy,AbortSignal.timeout(30))).rejects.toThrow();
  expect((await downloadRemoteFile(f.origin+'/file',f.policy)).name).toBe('notes.txt');
});

it('preserves literal percent escapes in query and plain header filenames over real HTTP',async()=>{
  const f=await serve((req,res)=>{
    res.setHeader('Content-Type','application/octet-stream');
    if(req.url?.startsWith('/plain'))res.setHeader('Content-Disposition','attachment; filename="report%20final.pdf"');
    if(req.url?.startsWith('/extended'))res.setHeader('Content-Disposition',"attachment; filename=ignored.pdf; filename*=UTF-8''report%2520final.pdf");
    res.end('exact percent filename bytes');
  });
  for(const path of ['/download?filename=report%2520final.pdf','/plain','/extended','/report%2520final.pdf']){
    expect(await downloadRemoteFile(f.origin+path,f.policy)).toEqual({name:'report%20final.pdf',bytes:Buffer.from('exact percent filename bytes')});
  }
});
