import {afterEach,expect,it,vi} from 'vitest';
import {OfficeDirtySignal,deferredOfficeStatus} from '../src/client/office/editor-updates';
afterEach(()=>vi.useRealTimers());
it('notifies immediately on the first edit, once per successful save, without delaying text input',()=>{
  const notify=vi.fn(),signal=new OfficeDirtySignal(notify);signal.changed();expect(notify).toHaveBeenCalledOnce();
  for(let n=0;n<1000;n++)signal.changed();expect(notify).toHaveBeenCalledOnce();
  // Failed/uncertain saves do not reset this latch. Only an acknowledged save does.
  signal.saved();signal.changed();expect(notify).toHaveBeenCalledTimes(2);
});
it('coalesces selection/change bursts and cancels stale page counter work on closure',async()=>{
  vi.useFakeTimers();const update=vi.fn(),status=deferredOfficeStatus(update);
  for(let n=0;n<1000;n++)status.schedule();expect(update).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(120);expect(update).toHaveBeenCalledOnce();expect(vi.getTimerCount()).toBe(0);
  status.schedule();status.dispose();await vi.advanceTimersByTimeAsync(500);expect(update).toHaveBeenCalledOnce();
});
