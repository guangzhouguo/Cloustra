import {it,expect} from 'vitest';
import {NativeBodyFeed} from '../src/server/native-body-feed';
import type {NativeFrame} from '../src/shared/native-body';

it('replays only missing increments and projects safe command facts without raw arguments, output or hidden content',()=>{
 const feed=new NativeBodyFeed(),seen:NativeFrame[]=[],threadId='one',turnId='turn';
 const emit=(method:string,extra:object)=>feed.observe({method,params:{threadId,turnId,...extra}});
 const stop=feed.watch(threadId,undefined,f=>seen.push(f));
 emit('item/started',{item:{type:'commandExecution',id:'cmd',command:'PRIVATE',commandActions:[{type:'read',path:'/PRIVATE/report.md'}]}});
 expect(seen.at(-1)).toMatchObject({kind:'item',item:{activityLabel:'正在读取 report.md'}});
 const last=seen.at(-1)!;stop();
 emit('item/commandExecution/outputDelta',{itemId:'cmd',delta:'PRIVATE'});
 emit('item/reasoning/textDelta',{itemId:'cmd',delta:'PRIVATE'});
 emit('item/completed',{item:{type:'commandExecution',id:'cmd',aggregatedOutput:'PRIVATE',status:'completed',exitCode:0}});
 const recovered:NativeFrame[]=[];
 feed.watch(threadId,last,f=>recovered.push(f))();
 expect(recovered.map(f=>f.seq)).toEqual([2,3]);
 expect(recovered[0]).toMatchObject({item:{activityLabel:expect.stringContaining('7 字节')}});
 expect(recovered[1]).toMatchObject({item:{exitCode:0,activityStatus:'completed'}});
 expect(JSON.stringify([...seen,...recovered])).not.toContain('PRIVATE');
});

it('resets an expired cursor to a bounded current item and ignores late text after completion',()=>{
 const feed=new NativeBodyFeed(),seen:NativeFrame[]=[],threadId='two',turnId='t';
 const emit=(method:string,extra:object)=>feed.observe({method,params:{threadId,turnId,...extra}});
 feed.watch(threadId,undefined,f=>seen.push(f))();
 for(let i=0;i<600;i++)emit('item/agentMessage/delta',{itemId:'item',delta:'文'});
 const recovered:NativeFrame[]=[];
 const stop=feed.watch(threadId,seen[0],f=>recovered.push(f));
 expect(recovered).toHaveLength(1);
 expect(recovered[0]).toMatchObject({kind:'reset',seq:600,items:[{text:'文'.repeat(600)}]});
 emit('item/completed',{item:{id:'item',type:'agentMessage',text:'最终',phase:'final_answer'}});
 emit('item/agentMessage/delta',{itemId:'item',delta:'过期'});
 expect(recovered.at(-1)).toMatchObject({kind:'item',item:{text:'最终',assistantPhase:'final'}});
 stop();
});

it('invalidates the replay buffer when the native bridge closes',()=>{
 const feed=new NativeBodyFeed(),seen:NativeFrame[]=[];
 const stop=feed.watch('t',undefined,v=>seen.push(v));
 feed.observe({method:'item/agentMessage/delta',params:{threadId:'t',turnId:'a',itemId:'i',delta:'前一连接'}});
 const old=seen.at(-1)!;
 feed.observe({method:'butler/connectionClosed'});
 expect(seen.at(-1)).toMatchObject({kind:'reset',items:[],seq:0});
 expect(seen.at(-1)!.epoch).not.toBe(old.epoch);
 const again:NativeFrame[]=[];
 feed.watch('t',old,v=>again.push(v))();
 expect(again).toEqual([seen.at(-1)]);
 stop();
});

it('forwards native phase changes without reasoning text and resumes tracking after a thread closes',async()=>{
 const {CodexActivityStatus}=await import('../src/server/codex-activity-status');
 const {NativeBody}=await import('../src/client/native-body');
 const {offlineSession}=await import('../src/client/cloud-session');
 const body=new NativeBody('one'),detail=offlineSession({id:'one',title:'one'});
 const feed=new NativeBodyFeed(),seen:NativeFrame[]=[];
 let notify!:(e:import('../src/server/codex-bridge').CodexNotification)=>void,subscriptions=0;
 const tracker=new CodexActivityStatus({bridge:{onEvent:f=>{notify=f;return()=>{};},subscribeActiveThread:async()=>{subscriptions++;return true;}},
   onActivity:(id,turn,phase)=>feed.activity(id,turn,phase)});
 const emit=(method:string,extra:object)=>{const e={method,params:{threadId:'one',turnId:'t',...extra}};feed.observe(e);notify(e);};
 const stop=feed.watch('one',undefined,f=>{seen.push(f);body.receive(f);});
 tracker.watch('one');tracker.watch('one');expect(subscriptions).toBe(1);
 emit('turn/started',{turn:{id:'t'}});
 emit('item/started',{item:{type:'reasoning',id:'hidden',text:'PRIVATE'}});
 expect(body.project(detail).nativeActivity?.phase).toBe('thinking');
 expect(JSON.stringify(seen)).not.toContain('PRIVATE');
 emit('thread/status/changed',{status:{type:'active',activeFlags:['waitingOnApproval']}});
 expect(body.project(detail).nativeActivity?.phase).toBe('approval');
 emit('thread/closed',{});tracker.watch('one');expect(subscriptions).toBe(2);
 stop();tracker.close();
});

it('never replaces a stored prefix with a suffix when a view joins an item that already started',async()=>{
 const {NativeBody}=await import('../src/client/native-body');
 const {offlineSession}=await import('../src/client/cloud-session');
 const body=new NativeBody('t'),detail=offlineSession({id:'t',title:'t'});
 detail.items=[{id:'i',kind:'agentMessage',turnId:'a',role:'assistant',timestamp:null,text:'先有的正文'}];
 const feed=new NativeBodyFeed(),stop=feed.watch('t',undefined,f=>body.receive(f));
 feed.observe({method:'item/agentMessage/delta',params:{threadId:'t',turnId:'a',itemId:'i',delta:'后来的段落'}});
 expect(body.project(detail).items[0].text).toContain('先有的正文');
 feed.observe({method:'item/completed',params:{threadId:'t',turnId:'a',item:{type:'agentMessage',id:'i',phase:'final_answer',text:'先有的正文和后来的段落'}}});
 expect(body.project(detail).items[0].text).toBe('先有的正文和后来的段落');
 stop();
});

it('retires an interrupted draft before a same-turn question or steering message, including on reconnect',async()=>{
 const {NativeBody}=await import('../src/client/native-body');
 const {offlineSession}=await import('../src/client/cloud-session');
 const threadId='order',turnId='turn',body=new NativeBody(threadId),feed=new NativeBodyFeed();
 const detail=offlineSession({id:threadId,title:'test'});
 detail.latestTurn={id:turnId,status:'inProgress'};
 const stop=feed.watch(threadId,undefined,f=>body.receive(f));
 const emit=(method:string,extra:object)=>feed.observe({method,params:{threadId,turnId,...extra}});
 const table='| A | B |\n|---|---|\n| 1 |';
 emit('item/agentMessage/delta',{itemId:'draft',delta:table});
 expect(body.project(detail).items.map(i=>i.text)).toEqual([table]);
 const timestamp=new Date(Date.now()+1000).toISOString();
 const prompt={id:'question',kind:'agentMessage',role:'assistant' as const,turnId,timestamp,text:'选择一个',asyncQuestions:[{title:'选择一个',options:['A','B']}]};
 const reply={id:'user',kind:'userMessage',role:'user' as const,turnId,timestamp,text:'选 A'};
 expect(body.project({...detail,items:[prompt]}).items.map(i=>i.id)).toEqual(['question']);
 expect(body.project({...detail,items:[reply]}).items.map(i=>i.id)).toEqual(['user']);
 detail.items=[prompt,reply];
 emit('item/started',{item:{type:'commandExecution',id:'tool'}});
 emit('item/commandExecution/outputDelta',{itemId:'tool',delta:'progress'});
 emit('item/agentMessage/delta',{itemId:'draft',delta:' 2 |'});
 expect(body.project(detail).items.map(i=>i.id)).toEqual(['question','user','tool']);
 const recovered=new NativeBody(threadId);
 feed.watch(threadId,undefined,f=>recovered.receive(f))();
 expect(recovered.project(detail).items.map(i=>i.id)).toEqual(['question','user','tool']);
 // A delayed history read can temporarily omit the question and the reply.
 emit('item/agentMessage/delta',{itemId:'draft',delta:'更多'});
 expect(body.project({...detail,items:[]}).items.map(i=>i.id)).toEqual(['tool']);
 stop();
});

it('uses a confirmed native item as the boundary for undated previews without filtering repeated text',async()=>{
 const {NativeBody}=await import('../src/client/native-body');
 const {offlineSession}=await import('../src/client/cloud-session');
 const threadId='undated',turnId='t',body=new NativeBody(threadId);
 const detail=offlineSession({id:threadId,title:'test'});
 const frame={threadId,turnId,epoch:'e'};
 const draft={id:'draft',turnId,role:'assistant' as const,kind:'agentMessage',timestamp:null,text:'相同的正文'};
 const tool={id:'tool',turnId,role:'tool' as const,kind:'commandExecution',timestamp:null,text:'执行中'};
 const current={...draft,id:'current'};
 body.receive({...frame,seq:3,kind:'reset',items:[draft,tool,current],status:'inProgress'});
 detail.items=[tool];
 expect(body.project(detail).items.map(i=>i.id)).toEqual(['tool','current']);
 body.receive({...frame,seq:4,kind:'append',id:'current',from:current.text.length,text:'继续'});
 detail.items=[{...draft,text:'相同的正文已完整保存'},tool];
 expect(body.project(detail).items.map(i=>i.text)).toEqual(['相同的正文已完整保存','执行中','相同的正文继续']);
});

it('does not carry outstanding previews into the next turn when history is behind',async()=>{
 const {NativeBody}=await import('../src/client/native-body');
 const {offlineSession}=await import('../src/client/cloud-session');
 const threadId='next',body=new NativeBody(threadId),detail=offlineSession({id:threadId,title:'test'});
 const frame={threadId,epoch:'e',turnId:'a'};
 body.receive({...frame,seq:0,kind:'reset',items:[]});
 body.receive({...frame,seq:1,kind:'append',id:'reply',from:0,text:'未完成'});
 expect(body.project(detail).items.map(i=>i.text)).toEqual(['未完成']);
 body.receive({...frame,turnId:'b',seq:2,kind:'turn',status:'inProgress'});
 body.receive({...frame,turnId:'b',seq:3,kind:'append',id:'reply',from:0,text:'新消息'});
 expect(body.project(detail).items.map(i=>i.text)).toEqual(['新消息']);
});

it('replays recent inactive session deltas after a long switch with no polling, then evicts the idle journal',async()=>{
 const {vi}=await import('vitest');
 vi.useFakeTimers();
 try{
  const feed=new NativeBodyFeed(),frames:NativeFrame[]=[],params={threadId:'a',turnId:'t',itemId:'m'};
  feed.watch('a',undefined,f=>frames.push(f))();
  vi.advanceTimersByTime(90000);
  feed.observe({method:'item/agentMessage/delta',params:{...params,delta:'最新回复'}});
  feed.watch('a',frames[0],f=>frames.push(f))();
  expect(frames[1]).toMatchObject({seq:1,epoch:frames[0].epoch});
  vi.advanceTimersByTime(301000);
  feed.watch('a',frames[1],f=>frames.push(f))();
  expect(frames[2]).toMatchObject({kind:'reset',items:[]});
 }finally{vi.useRealTimers();}
});

it('caps idle replay while retaining the open stream',()=>{
 const feed=new NativeBodyFeed(),seen:NativeFrame[]=[];
 const stop=feed.watch('open',undefined,f=>seen.push(f));
 for(let i=0;i<17;i++)feed.watch('idle'+i,undefined,f=>seen.push(f))();
 const replay:NativeFrame[]=[];
 feed.watch('idle0',seen[1],f=>replay.push(f))();
 expect(replay).toHaveLength(1);
 expect(replay[0]).toMatchObject({kind:'reset',threadId:'idle0'});
 feed.observe({method:'turn/started',params:{threadId:'open',turn:{id:'t',status:'inProgress'}}});
 expect(seen.at(-1)).toMatchObject({kind:'turn',threadId:'open'});
 stop();
});

it('separates desktop and submitted user inputs, progress, tools and final text during replay',async()=>{
 const {NativeBody}=await import('../src/client/native-body');
 const {offlineSession}=await import('../src/client/cloud-session');
 const {conversationEntries}=await import('../src/shared/conversation');
 const threadId='dual',turnId='turn',body=new NativeBody(threadId),feed=new NativeBodyFeed();
 const detail=offlineSession({id:threadId,title:'test'}),seen:NativeFrame[]=[];
 const emit=(method:string,extra:object)=>feed.observe({method,params:{threadId,turnId,...extra}});
 const observe=(f:NativeFrame)=>{seen.push(f);body.receive(f);};
 let stop=feed.watch(threadId,undefined,observe);
 const user={type:'userMessage',id:'desktop',content:[{type:'text',text:'开始',extra:'PRIVATE'}]};
 emit('item/started',{item:user});emit('item/completed',{item:user});
 expect(seen.filter(f=>f.kind==='item')).toHaveLength(1);
 emit('item/started',{item:{id:'p',type:'agentMessage',text:'',phase:'commentary'}});
 emit('item/agentMessage/delta',{itemId:'p',delta:'正在'});
 stop();const checkpoint=body.cursor;
 emit('item/agentMessage/delta',{itemId:'p',delta:'检查'});
 emit('item/completed',{item:{type:'agentMessage',id:'p',text:'正在检查'}});
 emit('item/reasoning/textDelta',{itemId:'hidden',delta:'PRIVATE'});
 emit('item/started',{item:{type:'commandExecution',id:'tool',command:'PRIVATE'}});
 emit('item/completed',{item:{...user,id:'phone',clientId:'send-1'}});
 emit('item/started',{item:{id:'f',type:'agentMessage',phase:'final_answer'}});
 emit('item/agentMessage/delta',{itemId:'f',delta:'检查'});
 stop=feed.watch(threadId,checkpoint,observe);
 expect(body.project(detail).items.map(i=>i.text)).toEqual(['开始','正在检查','命令执行','开始','检查']);
 emit('item/agentMessage/delta',{itemId:'p',delta:'过期'});
 emit('item/agentMessage/delta',{itemId:'f',delta:'完成'});
 const items=body.project(detail).items;
 expect(items[1].assistantPhase).toBe('commentary');
 expect(items[3].clientRequestId).toBe('send-1');
 expect(items[4]).toMatchObject({text:'检查完成',assistantPhase:'final'});
 expect(conversationEntries(items).map(i=>i.type==='message'?i.item.text:'activity'))
   .toEqual(['开始','正在检查','activity','开始','检查完成']);
 const stored={...items[3],id:'persisted',text:'带附件的原文',timestamp:null};
 expect(body.project({...detail,items:[...items.slice(0,3),stored]}).items.map(i=>i.text)).toEqual(['开始','正在检查','命令执行','带附件的原文','检查完成']);
 expect(JSON.stringify(seen)).not.toContain('PRIVATE');
 stop();
});

it('requests scoped recovery for structured input without replaying paths, prompts or raw content',()=>{
 const feed=new NativeBodyFeed(),seen:NativeFrame[]=[],recoveries:string[]=[];
 const stop=feed.watch('one',undefined,f=>seen.push(f),()=>recoveries.push('one'));
 const complete=(item:object)=>feed.observe({method:'item/completed',params:{threadId:'one',turnId:'t',item}});
 complete({id:'u',type:'userMessage',content:[{type:'localImage',path:'/PRIVATE'},{type:'text',text:'PRIVATE'}]});
 complete({id:'async',type:'agentMessage',phase:'final_answer',delivery:'async',text:'PRIVATE'});
 expect(recoveries).toHaveLength(2);
 expect(JSON.stringify(seen)).not.toContain('PRIVATE');
 stop();
});

it('never journals a provisional user item and purges a withdrawn assistant draft on replay',()=>{
 const feed=new NativeBodyFeed(),seen:NativeFrame[]=[];
 const emit=(method:string,item:object)=>feed.observe({method,params:{threadId:'one',turnId:'t',item}});
 const stop=feed.watch('one',undefined,f=>seen.push(f));
 const user={type:'userMessage',id:'u',content:[{type:'text',text:'PRIVATE'}]};
 emit('item/started',user);
 emit('item/completed',{...user,moderation:{display:{mode:'hide'}}});
 expect(JSON.stringify(seen)).not.toContain('PRIVATE');
 const response={type:'agentMessage',id:'p',phase:'commentary',text:'withdrawn'};
 emit('item/started',response);
 emit('item/completed',{...response,moderation:{moderated:true}});
 expect(seen.at(-1)).toMatchObject({kind:'item',item:{text:'',readWarning:'unreadable'}});
 const replay:NativeFrame[]=[];
 feed.watch('one',seen[0],f=>replay.push(f))();
 expect(JSON.stringify(replay)).not.toMatch(/PRIVATE|withdrawn/);
 stop();
});

it('keeps newer authoritative turns ahead of an idle replay and still accepts a genuinely newer turn',async()=>{
 const {NativeBody}=await import('../src/client/native-body');
 const {offlineSession}=await import('../src/client/cloud-session');
 const body=new NativeBody('one'),base=offlineSession({id:'one',title:'One'});
 const item=(turnId:string,time:string)=>({id:'u',turnId,kind:'userMessage',role:'user' as const,text:turnId,timestamp:'2026-12-20T01:'+time+':00Z'});
 base.latestTurn={id:'second',status:'completed'};
 base.items=[item('second','02')];
 const replay=(turnId:string,time:string)=>body.receive({kind:'reset',threadId:'one',epoch:'e',turnId,status:'completed',seq:1,items:[item(turnId,time)]});
 replay('first','01');
 expect(body.project(base)).toBe(base);
 expect(body.project(base)).toBe(base);
 replay('third','03');
 expect(body.project(base).items.map(i=>i.text)).toEqual(['second','third']);
});

it('does not open a turn on an orphaned tool result, including after reconnect and late failures',()=>{
 const threadId='late',feed=new NativeBodyFeed(),seen:NativeFrame[]=[];
 let reads=0;
 const stop=feed.watch(threadId,undefined,f=>seen.push(f),()=>reads++);
 const result=(turnId:string,type='commandExecution')=>feed.observe({method:'item/completed',params:{
  threadId,turnId,item:{id:'late-tool',type,status:'failed',exitCode:1}}});
 result('before-watch');
 expect(seen).toHaveLength(1);
 expect(reads).toBe(1);
 feed.observe({method:'turn/completed',params:{threadId,turn:{id:'latest',status:'completed'}}});
 result('older');
 result('latest');
 result('another','mcpToolCall');
 expect(seen).toHaveLength(2);
 expect(seen.at(-1)).toMatchObject({kind:'turn',turnId:'latest',status:'completed'});
 const replay:NativeFrame[]=[];
 feed.watch(threadId,undefined,f=>replay.push(f))();
 expect(replay).toEqual([expect.objectContaining({kind:'reset',turnId:'latest',status:'completed',items:[]})]);
 stop();
});

it('keeps the current reply and offsets through trailing output, tool and turn completions from unknown turns',()=>{
 const threadId='busy',feed=new NativeBodyFeed(),seen:NativeFrame[]=[];
 const stop=feed.watch(threadId,undefined,f=>seen.push(f));
 const emit=(method:string,turnId:string,extra:object)=>feed.observe({method,params:{threadId,turnId,...extra}});
 emit('turn/started','active',{});
 emit('item/agentMessage/delta','active',{itemId:'reply',delta:'first'});
 emit('item/commandExecution/outputDelta','old',{itemId:'other',delta:'late'});
 emit('item/completed','older',{item:{type:'fileChange',id:'old-file',status:'completed'}});
 emit('turn/completed','oldest',{turn:{id:'oldest',status:'completed'}});
 emit('item/agentMessage/delta','active',{itemId:'reply',delta:' second'});
 expect(seen.at(-1)).toMatchObject({turnId:'active',kind:'append',seq:3,from:5,text:' second'});
 emit('item/completed','active',{item:{type:'commandExecution',id:'finish',status:'failed'}});
 expect(seen.at(-1)).toMatchObject({kind:'item',turnId:'active',item:{activityStatus:'failed'}});
 emit('turn/completed','active',{turn:{status:'completed'}});
 expect(seen.at(-1)).toMatchObject({turnId:'active',kind:'turn',status:'completed'});
 stop();
});

it('consumes stray result and phase frames from older hosts without fabricating work or losing the next turn',async()=>{
 const {NativeBody}=await import('../src/client/native-body');
 const {offlineSession}=await import('../src/client/cloud-session');
 const threadId='legacy',body=new NativeBody(threadId),base=offlineSession({id:threadId,title:'test'});
 base.latestTurn={id:'latest',status:'completed'};
 const frame={threadId,epoch:'stream',turnId:'older'};
 const item={turnId:'older',id:'cmd',kind:'commandExecution',role:'tool' as const,text:'命令执行',activityStatus:'failed' as const,timestamp:null};
 body.receive({...frame,turnId:'latest',seq:0,kind:'reset',status:'completed',items:[]});
 expect(body.project(base)).toBe(base);
 body.receive({...frame,seq:1,kind:'item',item});
 body.receive({...frame,seq:2,kind:'activity',phase:'working'});
 expect(body.project(base)).toBe(base);
 expect(body.cursor).toEqual({epoch:'stream',seq:2});
 const joined=new NativeBody(threadId);
 joined.receive({...frame,turnId:'',seq:0,kind:'reset',items:[]});
 joined.receive({...frame,seq:1,kind:'turn',status:'completed'});
 const busy={...base,latestTurn:{id:'current',status:'inProgress' as const}};
 expect(joined.project(busy)).toBe(busy);
 body.receive({...frame,turnId:'new',seq:3,kind:'turn',status:'inProgress'});
 body.receive({...frame,turnId:'new',seq:4,kind:'append',id:'answer',text:'ok',from:0});
 body.receive({...frame,seq:5,kind:'item',item});
 body.receive({...frame,seq:6,kind:'activity',phase:'working'});
 body.receive({...frame,seq:7,kind:'turn',status:'completed'});
 body.receive({...frame,turnId:'new',seq:8,kind:'append',id:'answer',text:'!',from:2});
 const detail=body.project(base);
 expect(detail.latestTurn).toMatchObject({id:'new',status:'inProgress'});
 expect(detail.items.map(i=>i.text)).toEqual(['ok!']);
});

it('requires evidence of a live turn for a reset containing only completed tools, but accepts genuine starts',async()=>{
 const {NativeBody}=await import('../src/client/native-body');
 const {offlineSession}=await import('../src/client/cloud-session');
 const threadId='reconnect',body=new NativeBody(threadId),base=offlineSession({id:threadId,title:'test'});
 base.latestTurn={id:'latest',status:'completed'};
 const frame={threadId,epoch:'e',turnId:'unseen'};
 const item={turnId:'unseen',id:'cmd',kind:'commandExecution',role:'tool' as const,text:'命令执行',activityStatus:'completed' as const,timestamp:null};
 body.receive({...frame,seq:0,kind:'reset',status:'inProgress',items:[item],phase:'working'});
 expect(body.project(base)).toBe(base);
 body.receive({...frame,seq:1,kind:'turn',status:'inProgress'});
 body.receive({...frame,seq:2,kind:'item',item});
 expect(body.project(base).latestTurn).toEqual({id:'unseen',status:'inProgress'});
 expect(body.project(base).items.at(-1)?.activityStatus).toBe('completed');
 body.receive({...frame,epoch:'rejoined',seq:0,kind:'reset',status:'inProgress',items:[item]});
 base.latestTurn={id:'unseen',status:'inProgress'};
 expect(body.project(base).items.at(-1)?.activityStatus).toBe('completed');
});
