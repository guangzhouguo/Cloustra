import {afterEach,expect,it,vi} from 'vitest';
import {clearLegacyDesktopChecks,openUwPending} from '../src/client/codex-pending';
afterEach(()=>vi.unstubAllGlobals());
it('retires old desktop reminders only for the current computer and thread',()=>{
  const computer='/computers/11111111-1111-4111-8111-111111111111';
  const prefix=`${computer}:codex-desktop-check:v1:thread-a:`;
  const data=new Map([[prefix+'one','{}'],[prefix+'two','bad'],[`${computer}:codex-desktop-check:v1:thread-b:one`,'{}'],['codex-desktop-check:v1:thread-a:one','{}'],['draft','keep']]);
  vi.stubGlobal('localStorage',{get length(){return data.size;},key:(index:number)=>[...data.keys()][index],removeItem:(key:string)=>data.delete(key)});
  vi.stubGlobal('window',{location:{pathname:computer+'/'},dispatchEvent:vi.fn()});
  clearLegacyDesktopChecks('thread-a');
  expect([...data.keys()]).toEqual([`${computer}:codex-desktop-check:v1:thread-b:one`,'codex-desktop-check:v1:thread-a:one','draft']);
  openUwPending('thread-a');expect(window.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({detail:{computer,threadId:'thread-a'}}));
});
it('does not require browser storage to answer questions',()=>{
  vi.stubGlobal('localStorage',{get length(){throw Error('blocked');}});
  expect(()=>clearLegacyDesktopChecks('thread')).not.toThrow();
});
