import {it,expect,vi} from 'vitest';
import {attachConnectionDiagnostics,recordConnectionDiagnostic} from '../src/client/connection-diagnostics';
import {connectionDiagnosticFrame} from '../src/shared/connection-diagnostic';
class Socket extends EventTarget {readyState=0;send=vi.fn();open(){this.readyState=1;this.dispatchEvent(new Event('open'));}close(){this.readyState=3;this.dispatchEvent(Object.assign(new Event('close'),{code:1006}));}}
it('buffers failures until the same authorization reconnects, without private data or HTTP requests',()=>{
 const first=new Socket();let authorized=true;const check=()=>{if(!authorized)throw Error('expired');};attachConnectionDiagnostics(first as unknown as WebSocket,check,'token');first.open();first.close();
 recordConnectionDiagnostic({event:'read-timeout',operation:'codex.interactions',elapsedMs:10000});
 const next=new Socket();attachConnectionDiagnostics(next as unknown as WebSocket,check,'token');next.open();
 const frames=next.send.mock.calls.map(([v])=>connectionDiagnosticFrame.parse(JSON.parse(v)));expect(frames.flatMap(f=>f.records)).toEqual(expect.arrayContaining([expect.objectContaining({event:'socket-close',code:1006}),expect.objectContaining({event:'read-timeout',operation:'codex.interactions'})]));
 authorized=false;next.close();const other=new Socket();attachConnectionDiagnostics(other as unknown as WebSocket,()=>{},'new-token');other.open();expect(other.send.mock.calls.flatMap(([v])=>JSON.parse(v).records).some((r:any)=>r.event==='socket-close')).toBe(false);
});
it('rejects free text, identifiers and payloads in diagnostic records',()=>{
 const base={type:'connection.diagnostic',csrfToken:'synthetic',records:[{event:'read-timeout',operation:'codex.sync',elapsedMs:10000}]};expect(connectionDiagnosticFrame.safeParse(base).success).toBe(true);
 for(const key of ['text','url','threadId','cookie','reason'])expect(connectionDiagnosticFrame.safeParse({...base,records:[{...base.records[0],[key]:'private'}]}).success).toBe(false);
});

it('tags reconnects with a common page ID, distinct connection IDs and coarse device type',()=>{
 vi.stubGlobal('navigator',{userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',platform:'iPhone',maxTouchPoints:5,onLine:true});
 try{const a=new Socket();attachConnectionDiagnostics(a as unknown as WebSocket,()=>{},'device-token');a.open();a.close();const b=new Socket();attachConnectionDiagnostics(b as unknown as WebSocket,()=>{},'device-token');b.open();
 const first=JSON.parse(a.send.mock.calls[0][0]).records.find((r:any)=>r.event==='socket-open'),next=b.send.mock.calls.flatMap(([s])=>JSON.parse(s).records).find((r:any)=>r.event==='socket-open');
 expect(first.clientKind).toBe('phone');expect(next.clientId).toBe(first.clientId);expect(next.connectionId).not.toBe(first.connectionId);expect(first.clientId).toMatch(/^[a-f0-9-]{36}$/);expect(JSON.stringify(first)).not.toContain('iPhone');
 }finally{vi.unstubAllGlobals();}
});
