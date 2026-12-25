import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {WorkspaceLiveTarget} from '../src/shared/workspace-live';
import type {CodexDelivery} from '../src/shared/codex-sync';

const {watch,get,ready}=vi.hoisted(()=>({watch:vi.fn(),get:vi.fn(),ready:vi.fn()}));
vi.mock('../src/client/workspace-live-client',()=>({watchWorkspaceLive:watch,onWorkspaceLiveReady:ready}));
vi.mock('../src/client/api',()=>({apiGet:get,directSelected:()=>false}));
import {createDeliveryMonitor} from '../src/client/delivery-monitor';
const threadId='f8eabfed-6043-4523-be49-3feefcb7a05b';
const requestId='ebcd1749-8274-4398-bc71-1c30326fc245';
const receipt=(id:string):CodexDelivery=>({id,requestId:id,threadId,text:'send',status:'running',turnId:'turn',createdAt:'now',updatedAt:'now',error:null});
beforeEach(()=>{
 vi.useFakeTimers();vi.clearAllMocks();vi.stubGlobal('document',new EventTarget());vi.stubGlobal('window',new EventTarget());
 ready.mockReturnValue(()=>{});
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
it('streams recent and missing older requests and stops polling while subscriptions work',async()=>{
 const subscriptions:Array<{target:WorkspaceLiveTarget;update:(v:unknown)=>void;lost:()=>void;stop:ReturnType<typeof vi.fn>}>=[];
 watch.mockImplementation((target:WorkspaceLiveTarget,_cursor:string,update:(v:unknown)=>void,lost:()=>void)=>{
   const stop=vi.fn();subscriptions.push({target,update,lost,stop});return stop;
 });
 const receive=vi.fn();
 const monitor=createDeliveryMonitor({threadId,recent:true,requests:()=>[requestId],active:()=>true,fallbackMs:()=>1000,receive,error:e=>{throw e;}});
 try{
   monitor.trigger(true);await vi.advanceTimersByTimeAsync(0);
   expect(subscriptions.map(s=>s.target)).toEqual([{kind:'deliveries',id:threadId}]);
   subscriptions[0].update({cursor:'recent',value:[receipt('newer')]});
   await vi.advanceTimersByTimeAsync(250);
   expect(subscriptions[1].target).toEqual({kind:'deliveries',id:threadId,requestIds:[requestId]});
   subscriptions[1].update({cursor:'old',value:[receipt(requestId)]});
   await vi.advanceTimersByTimeAsync(10000);
   expect(get).not.toHaveBeenCalled();
   expect(receive.mock.calls.length).toBe(2);
   get.mockResolvedValue([receipt(requestId)]);
   subscriptions[1].lost();await vi.advanceTimersByTimeAsync(0);
   expect(get).toHaveBeenCalledTimes(1);
 }finally{monitor.stop();}
 expect(subscriptions[0].stop).toHaveBeenCalled();
});
it('recovers only the specified document send and stops its fallback after disposal',async()=>{
 watch.mockReturnValue(undefined);get.mockResolvedValue([receipt('different'),receipt(requestId)]);
 const receive=vi.fn(),monitor=createDeliveryMonitor({threadId,recent:false,requests:()=>[requestId],active:()=>true,fallbackMs:()=>1800,receive,error:e=>{throw e;}});
 monitor.trigger(true);await vi.advanceTimersByTimeAsync(0);
 expect(get.mock.calls[0][0]).toContain('requestIds='+requestId);
 expect(receive.mock.calls).toEqual([[[receipt(requestId)]]]);
 monitor.stop();await vi.advanceTimersByTimeAsync(5000);expect(get).toHaveBeenCalledTimes(1);
});
