import { afterEach, expect, it, vi } from 'vitest';
import { agentRequestId, clearAgentRequest } from '../src/client/agent-request';
afterEach(()=>vi.unstubAllGlobals());
it('retains an ambiguous request while another session succeeds',async()=>{
 const storage=new Map<string,string>();
 vi.stubGlobal('sessionStorage',{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)});
 const kind=crypto.randomUUID(),a={sessionId:'a',text:'first'},b={sessionId:'b',text:'second'};
 const first=await agentRequestId(kind,a),second=await agentRequestId(kind,b);
 expect(first).not.toBe(second);
 await clearAgentRequest(kind,b);
 expect(await agentRequestId(kind,a)).toBe(first);
 expect(await agentRequestId(kind,b)).not.toBe(second);
 expect([...storage.keys()].join(' ')).not.toContain('first');
});
it('uses separate computer scopes for otherwise identical requests',async()=>{
 const kind=crypto.randomUUID(),body={text:'same'};
 vi.stubGlobal('window',{location:{pathname:'/computers/11111111-1111-4111-8111-111111111111/'}});
 const first=await agentRequestId(kind,body);
 vi.stubGlobal('window',{location:{pathname:'/computers/22222222-2222-4222-8222-222222222222/'}});
 expect(await agentRequestId(kind,body)).not.toBe(first);
});
