import { afterEach, expect, it, vi } from 'vitest';
const hooks = vi.hoisted(() => ({values: [] as unknown[], effects: [] as Array<() => void | (() => void)>,initialData:undefined as unknown}));
vi.mock('react', () => ({
  useSyncExternalStore: (_:unknown,get:()=>unknown)=>get(),
  useLayoutEffect: (effect:()=>void)=>effect(),
  useState: (initial:unknown) => {
    const index = hooks.values.length;
    hooks.values.push(index===0&&hooks.initialData!==undefined?hooks.initialData:typeof initial === 'function' ? (initial as () => unknown)() : initial);
    return [hooks.values[index], (value:unknown) => {hooks.values[index]=typeof value==='function'?(value as (old:unknown)=>unknown)(hooks.values[index]):value;}];
  },
  useRef: (value:unknown) => ({current:value}), useCallback: (value:unknown) => value,
  useEffect: (effect:() => void | (() => void)) => {hooks.effects.push(effect);},
}));
import { useService } from '../src/client/hooks';
import { setAccessMode, setToken } from '../src/client/api';
import { watchServiceConnection, type ServiceSocket } from '../src/client/service-connection';

afterEach(() => {vi.useRealTimers();vi.unstubAllGlobals();hooks.values=[];hooks.effects=[];hooks.initialData=undefined;setToken('');setAccessMode('local');});
function environment() {
  vi.useFakeTimers();
  const page = Object.assign(new EventTarget(), {hidden:false});
  const browser = new EventTarget();
  vi.stubGlobal('window', browser);vi.stubGlobal('document', page);vi.stubGlobal('navigator', {onLine:true});
  return {page,browser};
}

it.each(['hidden','offline'])('quietly cancels an established bootstrap refresh when the page becomes %s', async transition => {
  const {page,browser} = environment();
  let backgroundSignal:AbortSignal | undefined;
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:['loaded']}))
    .mockImplementation((_path:string, init:RequestInit) => {
      backgroundSignal=init.signal!;
      return new Promise<Response>(() => {});
    });
  vi.stubGlobal('fetch', fetcher);
  const service=useService(),cleanup=hooks.effects[0]()!;
  try {
    await vi.advanceTimersByTimeAsync(1);
    const refresh=service.refresh();
    if(transition==='hidden'){page.hidden=true;page.dispatchEvent(new Event('visibilitychange'));}
    else {vi.stubGlobal('navigator',{onLine:false});browser.dispatchEvent(new Event('offline'));}
    expect(backgroundSignal!.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(16000);await refresh;
    expect({aborted:backgroundSignal!.aborted, error:hooks.values[1], loading:hooks.values[2], data:hooks.values[0]})
      .toEqual({aborted:true,error:'',loading:false,data:{csrfToken:'fixture',messages:['loaded']}});
  } finally {cleanup();}
});

it('starts a fresh bootstrap on picker return instead of coalescing the background request and ignores its stale reply', async () => {
  const {page,browser} = environment();
  const reads:Array<{signal:AbortSignal;finish:(response:Response)=>void}>=[];
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:['initial']}))
    .mockImplementation((_path:string,init:RequestInit) => new Promise<Response>(finish => reads.push({signal:init.signal!,finish})));
  vi.stubGlobal('fetch',fetcher);
  const service=useService(),cleanup=hooks.effects[0]()!;
  try {
    await vi.advanceTimersByTimeAsync(1);
    const background=service.refresh();
    page.hidden=true;page.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(14000);
    page.hidden=false;browser.dispatchEvent(new Event('pageshow'));
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(reads[0].signal.aborted).toBe(true);
    reads[1].finish(Response.json({csrfToken:'fixture',messages:['current']}));
    await vi.advanceTimersByTimeAsync(1);
    reads[0].finish(Response.json({csrfToken:'old',messages:['stale']}));await background;
    await vi.advanceTimersByTimeAsync(1);
    expect(hooks.values[0]).toEqual({csrfToken:'fixture',messages:['current']});
    expect(hooks.values[1]).toBe('');
    expect(hooks.values[2]).toBe(false);
  } finally {cleanup();}
});

it.each([0,1])('does not replace a socket in readyState %s for a burst of foreground notifications', async readyState => {
  const {page,browser}=environment();
  class Socket implements ServiceSocket {
    readyState=0;onopen:(()=>void)|null=null;onmessage:((event:{data:string})=>void)|null=null;
    onclose:(()=>void)|null=null;onerror:(()=>void)|null=null;
    close=vi.fn(() => {this.readyState=3;});
  }
  const sockets:Socket[]=[],refresh=vi.fn();
  const stop=watchServiceConnection({window:browser,document:page,isOnline:()=>true,
    createSocket:() => {const socket=new Socket();sockets.push(socket);return socket;},refresh,onConnected:()=>{}});
  try {
    sockets[0].readyState=readyState;if(readyState===1)sockets[0].onopen?.();
    browser.dispatchEvent(new Event('pageshow'));
    page.dispatchEvent(new Event('visibilitychange'));
    browser.dispatchEvent(new Event('online'));
    expect(sockets).toHaveLength(1);
    expect(sockets[0].close).not.toHaveBeenCalled();
  } finally {stop();}
});

it('recovers a transient established-bootstrap failure while the socket remains healthy and sends only heartbeats',async()=>{
  const {page,browser}=environment();
  // Only remote transport errors are surfaced to the user.
  setAccessMode('remote');
  const fetcher=vi.fn()
    .mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:['initial']}))
    .mockRejectedValueOnce(new TypeError('One bootstrap response was lost'))
    .mockResolvedValue(Response.json({csrfToken:'fixture',messages:['recovered']}));
  vi.stubGlobal('fetch',fetcher);
  const service=useService(),cleanup=hooks.effects[0]()!;
  class Socket implements ServiceSocket {
    readyState=0;onopen:(()=>void)|null=null;onmessage:((event:{data:string})=>void)|null=null;
    onclose:(()=>void)|null=null;onerror:(()=>void)|null=null;
    close(){this.readyState=3;}
  }
  const socket=new Socket();let stop:(()=>void)|undefined;
  try {
    await vi.advanceTimersByTimeAsync(1);
    stop=watchServiceConnection({window:browser,document:page,isOnline:()=>true,createSocket:()=>socket,
      refresh:()=>{void service.refresh();},onConnected:()=>{}});
    socket.readyState=1;socket.onopen?.();await vi.advanceTimersByTimeAsync(1);
    expect(hooks.values[1]).toMatch(/无法连接/);
    for(let i=0;i<3;i++){
      await vi.advanceTimersByTimeAsync(10000);
      socket.onmessage?.({data:JSON.stringify({type:'heartbeat'})});
    }
    expect(socket.readyState).toBe(1);
    expect(hooks.values[1]).toBe('');
    expect(hooks.values[0]).toEqual({csrfToken:'fixture',messages:['recovered']});
    const reads=fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);socket.onmessage?.({data:JSON.stringify({type:'heartbeat'})});
    expect(fetcher).toHaveBeenCalledTimes(reads);
  } finally {stop?.();cleanup();}
});

it.each(['hidden','offline'])('cancels a pending established-bootstrap retry while %s and recovers on return',async transition=>{
  const {page,browser}=environment();
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:['initial']}))
    .mockRejectedValueOnce(new TypeError('Lost response'))
    .mockResolvedValue(Response.json({csrfToken:'new-token',messages:['recovered']}));
  vi.stubGlobal('fetch',fetcher);
  const service=useService(),cleanup=hooks.effects[0]()!;
  try {
    await vi.advanceTimersByTimeAsync(1);await service.refresh();
    if(transition==='hidden'){page.hidden=true;page.dispatchEvent(new Event('visibilitychange'));}
    else{vi.stubGlobal('navigator',{onLine:false});browser.dispatchEvent(new Event('offline'));}
    await vi.advanceTimersByTimeAsync(20000);expect(fetcher).toHaveBeenCalledTimes(2);
    if(transition==='hidden'){page.hidden=false;page.dispatchEvent(new Event('visibilitychange'));}
    else{vi.stubGlobal('navigator',{onLine:true});browser.dispatchEvent(new Event('online'));}
    await vi.advanceTimersByTimeAsync(1);
    expect(hooks.values[1]).toBe('');expect(hooks.values[0]).toEqual({csrfToken:'new-token',messages:['recovered']});
    await vi.advanceTimersByTimeAsync(15000);expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {cleanup();}
});

it.each([401,403])('stops automatic established-bootstrap retries after HTTP %i but permits an explicit retry',async status=>{
  environment();
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:['initial']}))
    .mockResolvedValueOnce(Response.json({error:'Authorization rejected'},{status}))
    .mockResolvedValue(Response.json({csrfToken:'new-token',messages:['recovered']}));
  vi.stubGlobal('fetch',fetcher);
  const service=useService(),cleanup=hooks.effects[0]()!;
  try {
    await vi.advanceTimersByTimeAsync(1);await service.refresh();
    await vi.advanceTimersByTimeAsync(30000);expect(fetcher).toHaveBeenCalledTimes(2);
    expect(hooks.values[0]).toEqual({csrfToken:'fixture',messages:['initial']});
    await service.refresh();expect(fetcher).toHaveBeenCalledTimes(2);service.reconnect();await vi.advanceTimersByTimeAsync(1);expect(hooks.values[1]).toBe('');
    expect(hooks.values[0]).toEqual({csrfToken:'new-token',messages:['recovered']});
  } finally {cleanup();}
});
it('recovers retained content promptly when bootstrap succeeds again without a manual click',async()=>{
 environment();const fetcher=vi.fn().mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:['initial']})).mockRejectedValueOnce(new TypeError('Temporary disconnect')).mockResolvedValue(Response.json({csrfToken:'fixture',messages:['current']}));vi.stubGlobal('fetch',fetcher);const service=useService(),cleanup=hooks.effects[0]()!;
 try{await vi.advanceTimersByTimeAsync(1);await service.refresh();expect(hooks.values[0]).toMatchObject({messages:['initial']});await vi.advanceTimersByTimeAsync(750);expect(hooks.values[1]).toBe('');expect(hooks.values[0]).toMatchObject({messages:['current']});expect(fetcher.mock.calls.every(([,init])=>init.method==='GET')).toBe(true);}finally{cleanup();}
});
it('manual recovery aborts a hung read and ignores its later stale response',async()=>{
 environment();let oldSignal:AbortSignal|undefined,finish!:((value:Response)=>void);const fetcher=vi.fn().mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:['initial']})).mockImplementationOnce((_path,init)=>{oldSignal=init.signal;return new Promise<Response>(done=>finish=done);}).mockResolvedValue(Response.json({csrfToken:'fixture',messages:['current']}));vi.stubGlobal('fetch',fetcher);const service=useService(),cleanup=hooks.effects[0]()!;
 try{await vi.advanceTimersByTimeAsync(1);const stale=service.refresh();service.reconnect();await vi.advanceTimersByTimeAsync(1);expect(oldSignal?.aborted).toBe(true);expect(hooks.values[0]).toMatchObject({messages:['current']});finish(Response.json({csrfToken:'old',messages:['stale']}));await stale;expect(hooks.values[0]).toMatchObject({messages:['current']});}finally{cleanup();}
});

it('uses a short deadline during recovery instead of waiting fifteen seconds for another hung read',async()=>{
 environment();let pendingSignal:AbortSignal|undefined;
 const fetcher=vi.fn().mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:['initial']})).mockRejectedValueOnce(new TypeError('Lost response')).mockImplementationOnce((_path,init)=>{pendingSignal=init.signal;return new Promise<Response>(()=>{});}).mockResolvedValue(Response.json({csrfToken:'fixture',messages:['current']}));vi.stubGlobal('fetch',fetcher);
 const service=useService(),cleanup=hooks.effects[0]()!;
 try{await vi.advanceTimersByTimeAsync(1);await service.refresh();await vi.advanceTimersByTimeAsync(5800);expect(pendingSignal?.aborted).toBe(true);expect(hooks.values[1]).toBe('');expect(hooks.values[0]).toMatchObject({messages:['current']});}finally{cleanup();}
});
it('closes live notifications after an authorization rejection and explicitly recovers with the same token',async()=>{
 const {browser}=environment(),restarts=vi.fn();browser.addEventListener('butler-service-reconnect',restarts);
 const fetcher=vi.fn().mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:['initial']})).mockResolvedValueOnce(Response.json({error:'Pairing revoked'},{status:401})).mockResolvedValue(Response.json({csrfToken:'fixture',messages:['current']}));vi.stubGlobal('fetch',fetcher);
 const service=useService(),cleanup=hooks.effects[0]()!;
 try{await vi.advanceTimersByTimeAsync(1);await service.refresh();expect(restarts).toHaveBeenCalledTimes(1);await vi.advanceTimersByTimeAsync(30000);expect(fetcher).toHaveBeenCalledTimes(2);await service.refresh();expect(fetcher).toHaveBeenCalledTimes(2);service.reconnect();await vi.advanceTimersByTimeAsync(1);expect(restarts).toHaveBeenCalledTimes(3);expect(hooks.values[1]).toBe('');expect(hooks.values[0]).toMatchObject({messages:['current']});}finally{cleanup();}
});

it('immediately supersedes an old hung read on transport loss and bounds the first recovery read',async()=>{
 const {page,browser}=environment();const signals:AbortSignal[]=[];
 const fetcher=vi.fn().mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:['initial']})).mockImplementationOnce((_path,init)=>{signals.push(init.signal);return new Promise<Response>(()=>{});}).mockImplementationOnce((_path,init)=>{signals.push(init.signal);return new Promise<Response>(()=>{});}).mockResolvedValue(Response.json({csrfToken:'fixture',messages:['current']}));vi.stubGlobal('fetch',fetcher);
 const service=useService(),cleanup=hooks.effects[0]()!;
 class Socket implements ServiceSocket {readyState=0;onopen:(()=>void)|null=null;onmessage:((event:{data:string})=>void)|null=null;onclose:(()=>void)|null=null;onerror:(()=>void)|null=null;close(){this.readyState=3;}}
 let stop:(()=>void)|undefined;
 try{await vi.advanceTimersByTimeAsync(1);void service.refresh();const sockets:Socket[]=[];stop=watchServiceConnection({window:browser,document:page,isOnline:()=>true,createSocket:()=>{const socket=new Socket();sockets.push(socket);return socket;},refresh:recovering=>{void service.refresh(recovering);},onConnected:()=>{}});sockets[0].onerror?.();expect(signals[0].aborted).toBe(true);await vi.advanceTimersByTimeAsync(5800);expect(signals[1].aborted).toBe(true);expect(hooks.values[0]).toMatchObject({messages:['current']});}finally{stop?.();cleanup();}
});

it('ignores a failed old pagination request after manual recovery has already succeeded',async()=>{
 environment();hooks.initialData={csrfToken:'fixture',messages:[],messagePage:{before:'old-cursor'}};
 let fail!:(error:Error)=>void;const fetcher=vi.fn((path:string)=>path.startsWith('/api/messages?')?new Promise<Response>((_done,reject)=>fail=reject):Promise.resolve(Response.json({csrfToken:'fixture',messages:['current']})));vi.stubGlobal('fetch',fetcher);
 const service=useService(),cleanup=hooks.effects[0]()!;try{const old=service.loadOlderMessages();service.reconnect();await vi.advanceTimersByTimeAsync(1);expect(hooks.values[1]).toBe('');fail(new Error('Old page failed'));await old;expect(hooks.values[1]).toBe('');expect(hooks.values[0]).toMatchObject({messages:['current']});}finally{cleanup();}
});
it('keeps rejected authorization closed when explicit reconnect fails before revalidation',async()=>{
 environment();const fetcher=vi.fn().mockResolvedValueOnce(Response.json({csrfToken:'fixture',messages:[]})).mockResolvedValueOnce(Response.json({error:'Denied'},{status:403})).mockRejectedValueOnce(new TypeError('network')).mockResolvedValue(Response.json({csrfToken:'validated',messages:[]}));vi.stubGlobal('fetch',fetcher);
 const service=useService(),cleanup=hooks.effects[0]()!;
 try{await vi.advanceTimersByTimeAsync(1);await service.refresh();expect(hooks.values[5]).toBe(false);service.reconnect();await vi.advanceTimersByTimeAsync(1);expect(hooks.values[5]).toBe(false);await vi.advanceTimersByTimeAsync(2000);expect(hooks.values[5]).toBe(true);}finally{cleanup();}
});
