import {expect,it,vi} from 'vitest';
import {createBrowserPluginService} from '../src/server/browser-plugin/service';
import {openBrowserPlugin} from '../src/client/browser-plugin/controller';
const origin='https://browser.124-222-223-85.sslip.io:8449';
const issued=()=>({url:origin+'/#launch='+'a'.repeat(43),expiresAt:new Date(Date.now()+60000).toISOString()});
const owner=(id='phone')=>({kind:'paired' as const,principal:{sessionId:id,computerId:'computer',origin:'https://app.test',preview:true}});
function fixture(){const live=new Set(['phone','other']);const runtime={status:vi.fn(async()=>({available:true,state:'ready' as const,origin})),issue:vi.fn(async(_owner:string)=>issued()),revoke:vi.fn(async(_owner:string)=>{}),close:vi.fn(async()=>{})};return {live,runtime,service:createBrowserPluginService({runtime,channel:()=> 'development',previewEnabled:()=>true,computerId:()=> 'computer',publicOrigin:()=> 'https://app.test',isSessionValid:id=>live.has(id)})};}
it('new plugin validates pairing before issuing and revokes only invalid owners',async()=>{const f=fixture();await f.service.open(owner());await f.service.open(owner('other'));f.live.delete('phone');f.service.closeInvalid();expect(f.runtime.revoke).toHaveBeenCalledOnce();await expect(f.service.open(owner())).rejects.toThrow();expect(f.runtime.issue).toHaveBeenCalledTimes(2);await f.service.close();});
it('revocation while starting never returns a grant',async()=>{const f=fixture();f.runtime.issue.mockImplementation(async()=>{f.live.delete('phone');return issued();});await expect(f.service.open(owner())).rejects.toThrow();expect(f.runtime.revoke).toHaveBeenCalled();await f.service.close();});
it('runtime failure propagates without launching an old browser',async()=>{const f=fixture();f.runtime.issue.mockRejectedValue(Error('Unavailable'));await expect(f.service.open(owner())).rejects.toThrow('Unavailable');await f.service.close();});
it('launcher opens synchronously and only accepts configured HTTPS origin',async()=>{const popup={opener:{},location:{replace:vi.fn()},close:vi.fn()};const post=vi.fn(async()=>{expect(popup.opener).toBeNull();return issued();});expect((await openBrowserPlugin({origin,post,openWindow:()=>popup})).kind).toBe('opened');expect(post).toHaveBeenCalledWith('/api/browser-plugin/open',{});expect(popup.location.replace).toHaveBeenCalledWith(issued().url);});
it.each(['https://evil.test/#launch='+'a'.repeat(43),origin+'/other#launch='+'a'.repeat(43),'javascript:alert(1)'])('launcher refuses unsafe route %s',async url=>{await expect(openBrowserPlugin({origin,post:async()=>({...issued(),url}),openWindow:()=>null})).rejects.toThrow();});
it.each([false,true])('a cancelled open cannot return or revoke a newer owner connection (late failure %s)',async rejects=>{
 const f=fixture();let resolve!:(v:any)=>void,reject!:(e:Error)=>void;const first=new Promise<any>((r,j)=>{resolve=r;reject=j;});f.runtime.issue.mockReturnValueOnce(first);
 const old=f.service.open(owner());const oldResult=expect(old).rejects.toThrow();await f.service.stop(owner());await f.service.open(owner());const freshId=f.runtime.issue.mock.calls.at(-1)?.[0];
 if(rejects)reject(Error('late failure'));else resolve(issued());await oldResult;expect(f.runtime.revoke.mock.calls.some(([id])=>id===freshId)).toBe(false);await f.service.close();
});
