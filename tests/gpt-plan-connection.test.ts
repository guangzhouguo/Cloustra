import {expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GptPlanService,type PlanBackend} from '../src/server/orchestration/gpt-plan.js';
import {GptPlanBridge,checkMcpConnection} from '../src/server/orchestration/gpt-plan-bridge.js';
const base='https://mcp.example.test';
const metadata={issuer:base,authorization_endpoint:base+'/authorize',token_endpoint:base+'/token'};
it('reports configured origin reachability without granting or testing execution permission',async()=>{
 const request=vi.fn().mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(new Response(null,{status:401}));
 expect(await checkMcpConnection(base,request)).toMatchObject({state:'reachable'});
 expect(request).toHaveBeenCalledTimes(2);for(const [,options] of request.mock.calls)expect(options).toMatchObject({redirect:'error'});
 expect(request.mock.calls.every(([,options])=>!options.headers?.authorization)).toBe(true);
 expect(JSON.parse(request.mock.calls[1][1].body).method).toBe('initialize');
});
it.each(['dns','wrong-origin','missing-mcp','html'] as const)('does not present %s as a connected plugin',async failure=>{
 const request=vi.fn();
 if(failure==='dns')request.mockRejectedValue(Error('ENOTFOUND'));
 else request.mockResolvedValueOnce(failure==='html'?new Response('<html>login</html>'):Response.json({...metadata,...(failure==='wrong-origin'?{issuer:'https://old.example.test'}:{})})).mockResolvedValueOnce(new Response(null,{status:404}));
 expect(await checkMcpConnection(base,request)).toMatchObject({state:'unreachable'});
});
it('does not probe when unconfigured',async()=>{const request=vi.fn();expect(await checkMcpConnection(null,request)).toMatchObject({state:'unconfigured'});expect(request).not.toHaveBeenCalled();});


it('checks the real POST-only bridge without issuing a model operation',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'mcp-check-'));
 const backend={profiles:()=>[]} as unknown as PlanBackend,plans=new GptPlanService(dir,backend),bridge=new GptPlanBridge(dir,'http://127.0.0.1:4327',plans);
 try{
  await bridge.listen();bridge.configure({url:base});
  const request:typeof fetch=(url,options)=>fetch('http://127.0.0.1:'+bridge.port+new URL(String(url)).pathname,options);
  expect(await checkMcpConnection(base,request)).toMatchObject({state:'reachable'});expect(plans.list()).toEqual([]);
 }finally{await bridge.close();await plans.close();rmSync(dir,{recursive:true,force:true});}
});
