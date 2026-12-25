import {it,expect} from 'vitest';
import {SourceFeedbackJournal} from '../extensions/daily-chrome/feedback-journal';
it('keeps a sequence fence after bounded receipts expire and never repeats a native effect',async()=>{
 const journal=new SourceFeedbackJournal(2);let effects=0;const run=()=>Promise.resolve({phase:'dispatched' as const});for(let seq=1;seq<=4;seq++)await journal.run({requestId:'r'+seq,digest:'d'+seq,leaseId:'lease',seq},async()=>{effects++;return run();});await expect(journal.run({requestId:'r1',digest:'d1',leaseId:'lease',seq:1},run)).rejects.toMatchObject({code:'REQUEST_EXPIRED'});expect(effects).toBe(4);expect(await journal.run({requestId:'r4',digest:'d4',leaseId:'lease',seq:4},run)).toEqual({phase:'dispatched'});await expect(journal.run({requestId:'r4',digest:'different',leaseId:'lease',seq:5},run)).rejects.toMatchObject({code:'REQUEST_REUSED'});
});
