import {appendFileSync} from 'node:fs';
import {LlmAdapter} from '@deepseek-ai/dsh-llm';

// A deterministic provider for real SDK/Cordis integration tests. It performs
// no model request and receives no credential; its private log counts calls.
export const inject=['llm'];
export function apply(ctx,config){
  let calls=0;
  class FixtureAdapter extends LlmAdapter {
    async *stream(options){
      calls++;
      const tools=options.tools?.map(tool=>tool.name)??[];
      const parameters=options.tools?.[0]?.parameters;
      appendFileSync(config.callsFile,JSON.stringify({sessionId:options.sessionId,tools,calls,parameterKeys:Object.keys(parameters?.properties??{}),additionalProperties:parameters?.additionalProperties})+'\n');
      if(config.mode==='shared-files'){
        if(tools.slice().sort().join(',')!=='butler_files,butler_read_file,mac_butler_decide')throw Error('FIXTURE_UNEXPECTED_TOOLS');
        const readResultVisible=options.messages.some(message=>message.role==='tool'&&JSON.stringify(message.content).includes('SDK-FILE-197'));
        if(calls>2||readResultVisible!==(calls===2))throw Error('FIXTURE_FILE_RESULT_VISIBILITY');
      }else{
        if(calls!==1)throw Error('FIXTURE_UNEXPECTED_SECOND_MODEL_REQUEST');
        if(tools.length!==1||tools[0]!=='mac_butler_decide')throw Error('FIXTURE_UNEXPECTED_TOOLS');
      }
      if(config.mode==='text'){
        yield {type:'block-start',index:0,blockType:'text'};
        yield {type:'block-end',index:0,block:{type:'text',text:JSON.stringify(config.decision)}};
      }else{
        const args=config.mode==='invalid'?{action:'invalid',message:'Invalid fixture arguments'}:config.decision;
        const decision={name:'mac_butler_decide',args};
        const batch=config.mode==='shared-files'&&calls===1?[{name:'butler_files',args:{}},{name:'butler_read_file',args:{id:'F1'}}]:config.mode==='multiple'?[decision,decision]:[decision];
        for(const [index,tool] of batch.entries()){
          yield {type:'block-start',index,blockType:'tool-call'};
          yield {type:'block-end',index,block:{type:'tool-call',id:'fixture-call-'+calls+'-'+index,name:tool.name,arguments:JSON.stringify(tool.args)}};
        }
      }
      yield {type:'usage',usage:{inputTokens:11,outputTokens:7,totalTokens:18}};
      yield {type:'finish',reason:{kind:config.mode==='text'?'stop':'tool-calls'}};
    }
  }
  ctx.effect(()=>ctx.llm.registerAdapter(['butler-test'],new FixtureAdapter()));
}
