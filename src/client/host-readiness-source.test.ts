import {expect,it,vi} from 'vitest';
import {ReadinessSource} from './host-readiness-source';

it('shares one read across session and dialog subscriptions and refreshes a stale sample in place',async()=>{
 const read=vi.fn(async()=>1),source=new ReadinessSource(()=>true,read);
 const session=vi.fn(),dialog=vi.fn(),close=source.subscribe(dialog);
 source.subscribe(session);
 const first=source.refresh(),second=source.refresh(60000);
 close();
 await Promise.all([first,second]);
 expect(read).toHaveBeenCalledTimes(1);
 expect(dialog).not.toHaveBeenCalled();
 expect(session).toHaveBeenCalledTimes(1);
 source.subscribe(dialog);
 expect(await source.refresh(60000)).toBe(1);
 expect(read).toHaveBeenCalledTimes(1);
 read.mockResolvedValue(2);
 const manual=source.refresh();
 expect(source.getSnapshot()).toEqual({value:1,pending:false});
 await manual;
 expect(source.getSnapshot().value).toBe(2);
 expect(dialog).toHaveBeenCalledTimes(1);
 expect(session).toHaveBeenCalledTimes(2);
});

it('serializes a reconnect behind an outstanding probe without publishing stale state',async()=>{
 const source=new ReadinessSource(()=>true,async()=>'outdated');
 const states:Array<string|undefined>=[];
 source.subscribe(()=>states.push(source.getSnapshot().value));
 const connect=vi.fn(async()=>'ready');
 await Promise.all([source.refresh(),source.run(connect),source.run(connect),source.refresh()]);
 expect(connect).toHaveBeenCalledTimes(1);
 expect(states).toEqual([undefined,'ready']);
});

it('discards late replies and queued actions after changing host or revoking access',async()=>{
 const scope=new AbortController();
 const connect=vi.fn(async()=>'old host');
 const source=new ReadinessSource(()=>!scope.signal.aborted,async()=>{scope.abort();return 'old sample';});
 await source.run(async()=>'cached');
 expect(source.getSnapshot().value).toBe('cached');
 const response=source.refresh(),action=source.run(connect);
 expect(await response).toBeUndefined();
 expect(await action).toBeUndefined();
 expect(source.getSnapshot().value).toBeUndefined();
 expect(connect).not.toHaveBeenCalled();
});

it('never reports a failed agent as ready and retries a failed probe on the next read',async()=>{
 const probe=vi.fn(async()=>'ready');
 const source=new ReadinessSource(()=>true,probe,'unavailable');
 await source.refresh();
 probe.mockRejectedValueOnce(Error('offline'));
 await expect(source.refresh()).rejects.toThrow('offline');
 expect(source.getSnapshot().value).toBe('unavailable');
 expect(await source.refresh(60000)).toBe('ready');
});

it('invalidates a cached connection offline, including any later response from before the disconnect',async()=>{
 let finish!:(v:string)=>void;
 const pending=new Promise<string>(resolve=>{finish=resolve;});
 const source=new ReadinessSource(()=>true,async()=>pending,'offline');
 await source.run(async()=>'connected');
 const refresh=source.refresh();
 source.disconnect();
 expect(source.getSnapshot()).toEqual({value:'offline',pending:false});
 finish('connected');
 await refresh;
 expect(source.getSnapshot().value).toBe('offline');
 expect(await source.refresh(60000)).toBe('connected');
});
