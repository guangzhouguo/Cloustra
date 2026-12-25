import {it,expect,vi} from 'vitest';
import {MacHostScreen} from '../src/server/host-screen/native';
import type {HostScreenStatus} from '../src/shared/host-screen';
const locked:HostScreenStatus={state:'locked',user:'fixture',accessibility:true,canLock:false,canUnlock:false,quickUnlockConfigured:true,detail:'密码框未就绪'};
function fixture(){
 let status={...locked};
 const preparation={inspect:vi.fn(async()=>'ready' as const),prepare:vi.fn(async()=>{status={...status,canUnlock:true};}),permissions:vi.fn(async()=>{})};
 const native=new MacHostScreen(process.execPath,preparation);
 const execute=vi.spyOn(native as any,'execute').mockImplementation(async()=>({...status}));
 return {native,preparation,execute,setStatus:(v:Partial<HostScreenStatus>)=>{status={...status,...v};}};
}
it('uses the password-free preparer for wake, then reads readiness from the original credential helper',async()=>{
 const f=fixture();const result=await f.native.run('wake');
 expect(f.preparation.prepare).toHaveBeenCalledExactlyOnceWith();expect(f.execute).not.toHaveBeenCalledWith('wake');
 expect(result.canUnlock).toBe(true);expect(result.loginPreparation).toBe('ready');
});
it('preserves legacy wake when the new helper is not authorized',async()=>{
 const f=fixture();f.preparation.inspect.mockResolvedValue('permission-required' as any);
 const result=await f.native.run('wake');expect(f.preparation.prepare).not.toHaveBeenCalled();
 expect(f.execute).toHaveBeenCalledWith('wake');expect(result.loginPreparation).toBe('permission-required');
});
it('does not fall back to password input when preparation fails',async()=>{
 const f=fixture();f.preparation.prepare.mockRejectedValue(Error('unavailable'));
 await expect(f.native.run('wake')).rejects.toThrow();expect(f.execute).not.toHaveBeenCalled();
});
it('keeps the existing saved-password action on the original helper',async()=>{
 const f=fixture();f.setStatus({state:'unlocked'});await f.native.run('quick-unlock');
 expect(f.execute).toHaveBeenCalledExactlyOnceWith('quick-unlock',undefined);
 expect(f.preparation.prepare).not.toHaveBeenCalled();expect(f.preparation.permissions).not.toHaveBeenCalled();
});
it('requests new preparation permission only from an unlocked local permission operation',async()=>{
 const f=fixture();f.setStatus({state:'unlocked'});f.preparation.inspect.mockResolvedValue('permission-required' as any);
 await f.native.run('permissions');expect(f.preparation.permissions).toHaveBeenCalledOnce();
 expect(f.execute).not.toHaveBeenCalledWith('permissions',undefined);
 f.preparation.permissions.mockClear();f.setStatus({state:'locked'});
 await expect(f.native.run('permissions')).rejects.toThrow();expect(f.preparation.permissions).not.toHaveBeenCalled();
});
