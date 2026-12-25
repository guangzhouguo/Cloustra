import {expect,it,vi} from 'vitest';
import {probeNativeCapabilities} from '../src/server/agent-workbench/capabilities.js';
it('isolates unsupported methods and publishes only verified inventory fields',async()=>{
 const request=vi.fn(async(method:string)=>{
  if(method==='skills/list')return {data:[{cwd:'/project',skills:[{name:'research',description:'read',path:'/private',secret:'omit'}],errors:[]}]};
  if(method==='mcpServerStatus/list')throw Error('method not found; private token');
  return {marketplaces:[{name:'local',plugins:[{name:'tools',id:'p',password:'omit'}]}],marketplaceLoadErrors:[]};
 });
 const result=await probeNativeCapabilities({request} as never,'/project','thread');
 expect(result.skills).toMatchObject({state:'available',names:['research']});expect(result.mcp.state).toBe('unavailable');expect(result.plugins).toMatchObject({state:'available',names:['tools']});
 expect(JSON.stringify(result)).not.toMatch(/private|secret|password/);expect(request).toHaveBeenCalledWith('mcpServerStatus/list',expect.objectContaining({threadId:'thread'}));
});
it('does not advertise a directory from an unrecognized or partial response',async()=>{
 const result=await probeNativeCapabilities({request:async(method:string)=>method==='skills/list'?{data:[{skills:[],errors:[{message:'failed'}]}]}:method==='mcpServerStatus/list'?{data:[],nextCursor:'next'}:{}} as never,'/project',null);
 expect(result.skills.state).toBe('partial');expect(result.mcp.state).toBe('partial');expect(result.plugins.state).toBe('unavailable');
});
