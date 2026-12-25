import {expect,it,vi} from 'vitest';
import {AccessHandshake} from '../src/client/access-handshake';
const access={mode:'public' as const,paired:false,enabled:true,cloudInbox:true};
const deferred=<T,>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};};
function setup(read=vi.fn().mockResolvedValue(access)){
 const commit=vi.fn(),pending=vi.fn(),error=vi.fn();
 return {flow:new AccessHandshake({read,commit,pending,error}),read,commit,pending,error};
}
it('enters immediately on verified pairing and ignores a pre-pair unpaired response',async()=>{
 const old=deferred<typeof access>(),s=setup(vi.fn().mockReturnValue(old.promise));
 const refresh=s.flow.refresh();const send=deferred<{paired:boolean}>(),clear=vi.fn();
 const pair=s.flow.pair(access,()=>send.promise,clear);
 expect(s.pending).toHaveBeenLastCalledWith(true);expect(clear).not.toHaveBeenCalled();
 await s.flow.refresh();expect(s.read).toHaveBeenCalledTimes(1);
 old.resolve(access);await refresh;expect(s.commit).not.toHaveBeenCalled();
 send.resolve({paired:true});await pair;
 expect(s.commit).toHaveBeenCalledWith({...access,paired:true});expect(clear).toHaveBeenCalledTimes(1);
 expect(s.read).toHaveBeenCalledTimes(1);expect(s.pending).toHaveBeenLastCalledWith(false);
});
it('keeps input on rejection and prevents a second submission during the first tap',async()=>{
 const s=setup(),send=deferred<{paired:boolean}>(),clear=vi.fn(),submit=vi.fn(()=>send.promise);
 const first=s.flow.pair(access,submit,clear);await s.flow.pair(access,submit,clear);
 send.resolve({paired:false});await first;
 expect(submit).toHaveBeenCalledTimes(1);expect(clear).not.toHaveBeenCalled();expect(s.error).toHaveBeenCalled();
});
it('recovers a lost pairing response by reading the cookie, never replaying the invitation',async()=>{
 const s=setup(vi.fn().mockResolvedValue({...access,paired:true})),clear=vi.fn(),send=vi.fn().mockRejectedValue(Error('timeout'));
 await s.flow.pair(access,send,clear);
 expect(send).toHaveBeenCalledTimes(1);expect(s.read).toHaveBeenCalledTimes(1);
 expect(s.commit).toHaveBeenCalledWith({...access,paired:true});expect(clear).toHaveBeenCalledOnce();
});
it('preserves the form after a failed confirmation and suppresses completion after disposal',async()=>{
 const s=setup(vi.fn().mockRejectedValue(Error('offline'))),clear=vi.fn();
 await s.flow.pair(access,async()=>{throw Error('timeout');},clear);
 expect(clear).not.toHaveBeenCalled();expect(s.error).toHaveBeenCalled();
 const send=deferred<{paired:boolean}>();const pair=s.flow.pair(access,()=>send.promise,clear);
 s.flow.dispose();send.resolve({paired:true});await pair;
 expect(s.commit).not.toHaveBeenCalled();expect(clear).not.toHaveBeenCalled();
});
