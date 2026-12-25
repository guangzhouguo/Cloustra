import {expect,it} from 'vitest';
import {OwnerInferenceBridge} from '../src/server/brain-inference/bridge';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';import type {ServerResponse} from 'node:http';
it('retains the same stopped host request when retry-only metadata changes',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'host-retry-'));let submits=0,reads=0;
 const bridge=new OwnerInferenceBridge({directory,pollMs:0,authorize:async()=>{},call:async op=>{
  if(op==='submit')submits++;else reads++;
  return {id:'original-job',state:'unknown',cursor:0,events:[],authorizedHostPage:true};
 }});
 try{
  await bridge.listen();const connection=bridge.bind({sessionId:'native',agent:'codex-native',invocationId:randomUUID(),model:'fixture',sourceRevision:1});
  for(const attempt of [1,2]){
   const response=Object.assign(new EventEmitter(),{headersSent:false,destroyed:false,writeHead(){this.headersSent=true;},write(){return true;},end(){}}) as unknown as ServerResponse;
   await expect(bridge.respond(connection.apiKey,{model:'fixture',input:[{role:'user',content:[{type:'input_text',text:'same input'}]}],client_metadata:{turn_id:'same-turn',attempt}},response,{signal:new AbortController().signal,assertLocal(){},assertSource(){},assertActive:async()=>{}})).rejects.toMatchObject({status:400,code:'native_request_uncertain'});
  }
  expect(submits).toBe(1);expect(reads).toBeGreaterThan(0);
 }finally{await bridge.close();rmSync(directory,{recursive:true,force:true});}
});
