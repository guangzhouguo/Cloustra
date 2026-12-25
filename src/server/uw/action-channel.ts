/** A separate structured tool channel. Final assistant prose is always display
 * text, including JSON examples; it can never dispatch a selected-thread action. */
export const uwActionServer = String.raw`
import {createInterface} from 'node:readline';
import {writeFile} from 'node:fs/promises';
const output=process.argv[1];
const kinds={send_to_selected_session:'send',open_in_reader:'open'};
const tools=Object.keys(kinds).map(name=>({name,description:name==='send_to_selected_session'
 ? 'Only when the current user explicitly requests delegation: prepare one message for the currently selected original session. No other thread can be selected. This records a request; delivery happens after this turn.'
 : 'Only when the current user explicitly asks to open a sourced file in the Cloustra reader: prepare its exact file path.',
 inputSchema:{type:'object',properties:{message:{type:'string',minLength:1,maxLength:16000}},required:['message'],additionalProperties:false}}));
for await(const line of createInterface({input:process.stdin})){
 let request;try{request=JSON.parse(line);}catch{continue;}
 if(request.id===undefined)continue;
 let result,error;
 if(request.method==='initialize')result={protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'uw-actions',version:'1'}};
 else if(request.method==='tools/list')result={tools};
 else if(request.method==='tools/call'){
  const name=request.params?.name,args=request.params?.arguments,message=args?.message;
  try{
   if(!Object.hasOwn(kinds,name)||!args||Object.keys(args).length!==1||typeof message!=='string'||!message.trim()||message.length>16000)throw Error('Invalid selected-session action');
   await writeFile(output,JSON.stringify({kind:kinds[name],message:message.trim()}),{flag:'wx',mode:0o600});
   result={content:[{type:'text',text:'Prepared one selected-session action. Delivery has not occurred yet; finish this turn without claiming it was sent.'}]};
  }catch{result={isError:true,content:[{type:'text',text:'Action rejected: invalid request or an action was already prepared this turn.'}]};}
 }else if(request.method==='ping')result={};
 else error={code:-32601,message:'Unknown method'};
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,...(error?{error}:{result})})+'\n');
}`;
