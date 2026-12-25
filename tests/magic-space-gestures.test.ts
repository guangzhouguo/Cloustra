import {afterEach,expect,it,vi} from 'vitest';
import {createFileCardGesture} from '../src/client/magic-space-gestures';
afterEach(()=>vi.useRealTimers());
it('long press opens actions once and consumes the follow-up tap instead of opening the file',()=>{
  vi.useFakeTimers();const show=vi.fn(),gesture=createFileCardGesture(show);
  gesture.start(1,20,30);vi.advanceTimersByTime(500);expect(show).toHaveBeenCalledWith(20,30);
  gesture.end();expect(gesture.consumeClick()).toBe(true);expect(gesture.consumeClick()).toBe(false);
});
it('ordinary taps, scrolling and multi-touch never open the menu',()=>{
  vi.useFakeTimers();const show=vi.fn(),gesture=createFileCardGesture(show);
  gesture.start(1,0,0);gesture.end();vi.advanceTimersByTime(600);expect(gesture.consumeClick()).toBe(false);
  gesture.start(1,0,0);gesture.move(1,0,20);vi.advanceTimersByTime(600);
  gesture.start(1,0,0);gesture.start(2,0,0);vi.advanceTimersByTime(600);expect(show).not.toHaveBeenCalled();
});
it('native context menu cancels the hold timer and disposal stops pending gestures',()=>{
  vi.useFakeTimers();const show=vi.fn(),gesture=createFileCardGesture(show);
  gesture.start(1,20,30);gesture.context(40,50);vi.advanceTimersByTime(600);expect(show).toHaveBeenCalledTimes(1);expect(show).toHaveBeenCalledWith(40,50);
  gesture.start(1,0,0);gesture.cancel();vi.advanceTimersByTime(600);expect(show).toHaveBeenCalledTimes(1);
});
it('a later right click can reopen the menu after dismissal',()=>{
  const show=vi.fn(),gesture=createFileCardGesture(show);
  gesture.context(40,50);gesture.context(45,55);expect(show).toHaveBeenCalledTimes(2);
});
