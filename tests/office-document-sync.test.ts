import {expect,it,vi} from 'vitest';
import {dispatchSyncEvent} from '../src/client/sync-events';
import {OFFICE_WORKSPACE_ID as threadId} from '../src/shared/office-workspace';
import {subscribeOfficeDocuments} from '../src/client/office-document-sync';

it('shares a refresh across tabs and coalesces changes arriving during that request',async()=>{
 vi.useFakeTimers();
 let resolve!:()=>void;
 const read=vi.fn().mockImplementationOnce(()=>new Promise<void>(done=>{resolve=done;})).mockResolvedValue(undefined);
 const stop=subscribeOfficeDocuments(read);
 const change=()=>dispatchSyncEvent({type:'documents.changed',threadId});
 try{
  dispatchSyncEvent({type:'documents.changed',threadId:'another-session'});
  await vi.advanceTimersByTimeAsync(5000);expect(read).not.toHaveBeenCalled();
  change();change();await vi.advanceTimersByTimeAsync(250);expect(read).toHaveBeenCalledTimes(1);
  change();change();resolve();await vi.advanceTimersByTimeAsync(5000);expect(read).toHaveBeenCalledTimes(2);
  stop();change();await vi.advanceTimersByTimeAsync(5000);expect(read).toHaveBeenCalledTimes(2);
 }finally{stop();vi.useRealTimers();}
});
