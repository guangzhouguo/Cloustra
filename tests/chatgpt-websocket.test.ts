import {afterEach,expect,it,vi} from 'vitest';
import {WebSocket,WebSocketServer} from 'ws';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ChatGptProvider} from '../src/server/chatgpt/provider';
import {UwChatGptStore} from '../src/server/uw-chatgpt/store';
import {UwChatGptService} from '../src/server/uw-chatgpt/service';

const cleanup:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
function respond(ws:WebSocket,id:string,text='answer',usage:{input_tokens:number;output_tokens:number}|null={input_tokens:40,output_tokens:30}){
 ws.send(JSON.stringify({type:'response.created',response:{id}}));
 ws.send(JSON.stringify({type:'response.output_text.delta',response_id:id,delta:text}));
 ws.send(JSON.stringify({type:'response.completed',response:{id,status:'completed',model:'gpt-test',...(usage?{usage}:{}),output:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]}}));
}
async function fixture(handler?:(socket:WebSocket,body:any,index:number)=>void){
 const directory=mkdtempSync(join(tmpdir(),'gpt-ws-')),server=new WebSocketServer({host:'127.0.0.1',port:0});
 await new Promise<void>(r=>server.once('listening',r));
 const calls:Array<{body:any;socket:WebSocket}>=[],headers:string[]=[];
 server.on('connection',(socket,request)=>{headers.push(request.headers.authorization||'');socket.on('message',raw=>{const body=JSON.parse(raw.toString());calls.push({body,socket});if(handler)handler(socket,body,calls.length);else respond(socket,`resp_${calls.length}`);});});
 const open=vi.fn((url:string,options:any)=>{expect(url).toBe('wss://api.openai.com/v1/responses');return new WebSocket(`ws://127.0.0.1:${(server.address() as {port:number}).port}`,options);});
 const provider=new ChatGptProvider({directory,webSocket:open,fetch:async()=>{throw Error('HTTP inference is not expected in the socket tests');}});
 cleanup.push(async()=>{for(const client of server.clients)client.terminate();await new Promise<void>(r=>server.close(()=>r()));rmSync(directory,{recursive:true,force:true});});
 cleanup.push(()=>provider.close());await provider.configureApiKey({apiKey:'sk-test',model:'gpt-test'});
 const send=(key:string,input:Array<{role:'user'|'assistant';content:string}>,signal=new AbortController().signal)=>provider.complete({conversationKey:key,input,instructions:'discuss',signal,onDelta:()=>{}});
 return {provider,calls,open,send,headers};
}
const first=[{role:'user' as const,content:'main context'},{role:'user' as const,content:'1001'}];
const second=[...first,{role:'assistant' as const,content:'answer'},{role:'user' as const,content:'1002'}];
it('opens lazily and sends only 1002 on a confirmed same-session continuation',async()=>{
 const f=await fixture();await f.provider.status();expect(f.open).not.toHaveBeenCalled();
 expect(await f.send('a',first)).toMatchObject({contextMode:'rebuilt'});
 expect(await f.send('a',second)).toMatchObject({contextMode:'incremental'});
 expect(f.open).toHaveBeenCalledTimes(1);
 expect(f.calls[1].body).toMatchObject({type:'response.create',store:false,previous_response_id:'resp_1',input:[{role:'user',content:'1002'}]});
 expect(f.calls[1].body).not.toHaveProperty('stream');expect(f.calls[1].body).not.toHaveProperty('conversation');
});
it('isolates sessions and rebuilds edited context or changed model/account',async()=>{
 const f=await fixture();await f.send('a',first);await f.send('b',[{role:'user',content:'B_ONLY'}]);
 expect(JSON.stringify(f.calls[1].body)).not.toContain('1001');
 await f.send('a',[{role:'user',content:'corrected'},...second.slice(1)]);
 expect(f.calls[2].body).not.toHaveProperty('previous_response_id');
 await f.provider.updateSettings({model:'gpt-other'});await f.send('a',second);
 expect(f.calls[3].body).not.toHaveProperty('previous_response_id');
 await f.provider.configureApiKey({apiKey:'sk-second'});await f.send('a',second);
 expect(f.headers.at(-1)).toBe('Bearer sk-second');expect(f.calls[4].body).not.toHaveProperty('previous_response_id');
});
it('recovers only an explicitly rejected missing predecessor, once, with full prepared context',async()=>{
 const f=await fixture((ws,body,index)=>{if(index===2)ws.send(JSON.stringify({type:'error',code:'previous_response_not_found'}));else respond(ws,`resp_${index}`);});
 await f.send('a',first);expect(await f.send('a',second)).toMatchObject({contextMode:'rebuilt'});
 expect(f.calls).toHaveLength(3);expect(f.calls[2].body.input).toEqual(second);expect(f.calls[2].body).not.toHaveProperty('previous_response_id');
});
it('never automatically replays uncertain or stopped generation; the next user turn rebuilds',async()=>{
 const f=await fixture((ws,_body,index)=>{if(index===1){ws.send(JSON.stringify({type:'response.output_text.delta',delta:'partial'}));ws.close();}else respond(ws,`resp_${index}`);});
 await expect(f.send('a',first)).rejects.toMatchObject({safeForDisplay:true});expect(f.calls).toHaveLength(1);
 await f.send('a',[...first,{role:'user',content:'retry explicitly'}]);expect(f.calls[1].body).not.toHaveProperty('previous_response_id');
});
it('cancels an active socket and rejects partial completion or cross-response events',async()=>{
 const f=await fixture((ws,_body,index)=>{if(index>1){ws.send(JSON.stringify({type:'response.created',response:{id:'resp_expected'}}));respond(ws,'resp_wrong');}});
 const abort=new AbortController(),pending=f.send('a',first,abort.signal).catch(error=>error);
 await vi.waitFor(()=>expect(f.calls).toHaveLength(1));abort.abort();expect(await pending).toMatchObject({code:'cancelled'});
 await expect(f.send('a',first)).rejects.toMatchObject({safeForDisplay:true});
});

it('continues real host discussion 1001 → 1002, and reconstructs its local records after restart',async()=>{
 const f=await fixture(),directory=mkdtempSync(join(tmpdir(),'gpt-service-ws-')),store=new UwChatGptStore(join(directory,'discussion.sqlite'));
 const main={sessionId:'a',messages:[{id:'m1',role:'user' as const,text:'MAIN_FACT',timestamp:null}],complete:true,note:'完整',revision:'1',observedAt:'now'};
 const options={store,provider:f.provider,source:{sync:async()=>structuredClone(main)},session:(id:string)=>id==='a'?{id,title:'Proj / Session'}:null};
 const service=new UwChatGptService(options);
 cleanup.push(async()=>{await service.close();store.close();rmSync(directory,{recursive:true,force:true});});
 const settled=()=>vi.waitFor(()=>expect(store.list('a').every(r=>r.status==='completed')).toBe(true));
 await service.get('a');expect(f.calls).toHaveLength(0);
 await service.send('a',{requestId:'1001',text:'1001'});await settled();
 const id=store.conversation('a')!.id;
 await service.send('a',{requestId:'1002',text:'1002'});await settled();
 expect(f.calls[1].body.input).toEqual([{role:'user',content:'1002'}]);expect(store.list('a')[1].contextMode).toBe('incremental');
 await service.close();await f.provider.close();const fresh=await fixture();
 const resumed=new UwChatGptService({...options,provider:fresh.provider});cleanup.push(()=>resumed.close());
 await resumed.send('a',{requestId:'1003',text:'1003'});await settled();
 expect(fresh.calls[0].body).not.toHaveProperty('previous_response_id');
 const restored=JSON.stringify(fresh.calls[0].body.input);for(const fact of ['MAIN_FACT','1001','1002','1003','answer'])expect(restored).toContain(fact);
 expect(store.conversation('a')!.id).toBe(id);expect(JSON.stringify(main)).not.toContain('1002');
});

it.each([
 {name:'large reported reasoning/context usage',usage:{input_tokens:46000,output_tokens:3000}},
 {name:'missing usage',usage:null},
])('rebuilds instead of retaining unbounded context when $name',async({usage})=>{
 const f=await fixture((ws,_body,index)=>respond(ws,`resp_${index}`,'answer',usage));
 await f.send('a',first);expect(await f.send('a',second)).toMatchObject({contextMode:'rebuilt'});
 expect(f.calls[1].body).not.toHaveProperty('previous_response_id');expect(f.calls[1].body.input).toEqual(second);
});
it('includes new input allowance before deciding to continue',async()=>{
 const f=await fixture((ws,_body,index)=>respond(ws,`resp_${index}`,'answer',{input_tokens:47000,output_tokens:800}));
 await f.send('a',first);const next=[...second.slice(0,-1),{role:'user' as const,content:'新'.repeat(100)}];
 expect(await f.send('a',next)).toMatchObject({contextMode:'rebuilt'});
 expect(f.calls[1].body).not.toHaveProperty('previous_response_id');
});
