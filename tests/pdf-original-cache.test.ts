import {afterEach,expect,it,vi} from 'vitest';
import {retainOriginalPdf} from '../src/client/pdf-original-cache';
const controllers:AbortController[]=[];
const access=()=>{const signal=new AbortController();controllers.push(signal);return signal;};
afterEach(()=>{for(const signal of controllers.splice(0))signal.abort();vi.useRealTimers();});
const fixture=()=>{const document={fixture:true},destroy=vi.fn(async()=>{}),create=vi.fn(async()=>({promise:Promise.resolve(document),destroy}) as any);return {document,destroy,create};};
it('reuses a parsed original across remounts without destroying another active page',async()=>{
 const signal=access(),blob=new Blob(['original']),f=fixture(),a=retainOriginalPdf(blob,f.create,signal.signal),b=retainOriginalPdf(blob,f.create,signal.signal);
 expect(await a.document).toBe(f.document);expect(await b.document).toBe(f.document);a.release();expect(f.destroy).not.toHaveBeenCalled();b.release();
 const reopened=retainOriginalPdf(blob,f.create,signal.signal);expect(await reopened.document).toBe(f.document);expect(f.create).toHaveBeenCalledOnce();reopened.release();
});
it('expires idle workers and destroys a retained document immediately on access revocation',async()=>{
 vi.useFakeTimers();const signal=access(),blob=new Blob(['original']),f=fixture(),a=retainOriginalPdf(blob,f.create,signal.signal);await a.document;a.release();
 await vi.advanceTimersByTimeAsync(30000);expect(f.destroy).toHaveBeenCalledOnce();
 const b=retainOriginalPdf(blob,f.create,signal.signal);await b.document;signal.abort();expect(f.destroy).toHaveBeenCalledTimes(2);b.release();
 expect(()=>retainOriginalPdf(blob,f.create,signal.signal)).toThrow();
});
it('bounds idle workers while keeping active pages alive',async()=>{
 const signal=access(),fixtures=[fixture(),fixture(),fixture()],leases=fixtures.map(f=>retainOriginalPdf(new Blob(['original']),f.create,signal.signal));await Promise.all(leases.map(l=>l.document));
 leases[0].release();expect(fixtures[0].destroy).toHaveBeenCalledOnce();expect(fixtures[1].destroy).not.toHaveBeenCalled();expect(fixtures[2].destroy).not.toHaveBeenCalled();leases[1].release();leases[2].release();
});
