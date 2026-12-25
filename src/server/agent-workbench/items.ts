import type {ThreadItem} from '../../shared/codex-protocol/v2/ThreadItem.js';
import type {ServerMessage} from '../../shared/agent-workbench.js';

export const object=(value:unknown):Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const text=(value:unknown)=>typeof value==='string'?value:'';
const strings=(value:unknown)=>Array.isArray(value)?value.filter((v):v is string=>typeof v==='string'):[];
const status=(value:unknown):ServerMessage['activityStatus']=>['inProgress','completed','failed','declined'].includes(text(value))?value as ServerMessage['activityStatus']:undefined;
const labels:Partial<Record<ThreadItem['type'],string>>={commandExecution:'命令执行',fileChange:'文件修改',mcpToolCall:'工具调用',dynamicToolCall:'动态工具调用',collabAgentToolCall:'助手协作',subAgentActivity:'子助手活动',webSearch:'网页搜索',contextCompaction:'上下文已整理',functionCallOutput:'工具返回',sleep:'等待',enteredReviewMode:'开始审阅',exitedReviewMode:'结束审阅',imageView:'图片查看',hookPrompt:'自动化提示',reasoning:'思考摘要',plan:'执行计划'};

/** Public content only: no arguments, MCP metadata, private reasoning or agent prompts. */
function contentText(content:unknown):{value:string;omitted:boolean}{
 if(!Array.isArray(content))return {value:'',omitted:content!=null};
 const parts:string[]=[];let omitted=false;
 for(const value of content){const part=object(value);if(['text','inputText','output_text'].includes(text(part.type))&&typeof part.text==='string')parts.push(part.text);else omitted=true;}
 return {value:parts.join('\n'),omitted};
}

/** Upstream's generated union is the reference; wire fields still need validation. */
export function projectNativeItem(value:unknown,turnId:string):ServerMessage|null{
 const item=object(value);if(typeof item.id!=='string'||!item.id||typeof item.type!=='string'||!item.type)return null;
 const type=item.type as ThreadItem['type'];
 const message:ServerMessage={id:item.id,turnId,kind:item.type,role:'tool',text:'',activityStatus:status(item.status)};
 if(typeof item.startedAtMs==='number'&&Number.isFinite(item.startedAtMs)){const date=new Date(item.startedAtMs);if(Number.isFinite(date.getTime()))message.timestamp=date.toISOString();}
 const label=Object.hasOwn(labels,type)?labels[type]:undefined;if(label)message.activityLabel=label;
 switch(type){
  case 'agentMessage':{
   message.role='assistant';
   if(item.phase!=null&&!['commentary','final','final_answer'].includes(text(item.phase))){
    message.readWarning='unreadable';message.displayRestricted=true;return message;
   }
   const moderation=object(item.moderation),display=object(moderation.display);
   // Until the client implements the full display contract, never leak a hidden
   // answer (or its questions) through a generic fallback renderer.
   if(moderation.moderated===true||['hide','block'].includes(text(display.mode))){message.text='此回复包含原生展示限制，请在支持该展示协议的客户端查看。';message.readWarning='unreadable';message.displayRestricted=true;return message;}
   message.text=text(item.text);
   if(item.delivery==='async'&&Array.isArray(item.questions)&&item.questions.every(q=>{const v=object(q);return typeof v.title==='string'&&(v.options===null||Array.isArray(v.options)&&v.options.every(o=>typeof o==='string'));})){
    message.asyncQuestions=item.questions.map(q=>{const v=object(q);return {title:v.title as string,options:v.options as string[]|null};});
   }
   if(item.phase==='commentary')message.assistantPhase='commentary';
   else if(['final','final_answer'].includes(text(item.phase))&&!message.asyncQuestions?.length)message.assistantPhase='final';
   return message;
  }
  case 'userMessage':message.role='user';message.text=contentText(item.content).value;return message;
  case 'plan':message.text=text(item.text);break;
  case 'reasoning':message.text=strings(item.summary).join('\n');break;
  case 'commandExecution':{
   if(typeof item.exitCode==='number'&&Number.isSafeInteger(item.exitCode))message.exitCode=item.exitCode;
   message.text=[text(item.command)||label,text(item.aggregatedOutput),message.exitCode===undefined?'':`退出码 ${message.exitCode}`].filter(Boolean).join('\n');break;
  }
  case 'fileChange':{
   const changes=Array.isArray(item.changes)?item.changes.map(object):[];
   message.text=[label,...changes.map(change=>[text(change.path),text(change.diff)].filter(Boolean).join('\n'))].filter(Boolean).join('\n');
   message.activitySteps=changes.filter(c=>typeof c.path==='string').map(c=>({kind:'edit',label:'修改文件',filePath:c.path as string,fileName:(c.path as string).split(/[\\/]/).at(-1)}));break;
  }
  case 'mcpToolCall':{
   const content=contentText(object(item.result).content);
   message.activityLabel=[label,text(item.server),text(item.tool)].filter(Boolean).join(' · ');
   message.text=[message.activityLabel,content.value,text(object(item.error).message)].filter(Boolean).join('\n');
   if(content.omitted)message.readWarning='attachment';break;
  }
  case 'dynamicToolCall':{
   const content=contentText(item.contentItems);message.activityLabel=[label,text(item.tool)].filter(Boolean).join(' · ');
   message.text=[message.activityLabel,content.value].filter(Boolean).join('\n');if(content.omitted)message.readWarning='attachment';break;
  }
  case 'functionCallOutput':{
   const content=typeof item.output==='string'?{value:item.output,omitted:false}:contentText(item.output);
   message.text=[label,text(item.name),content.value].filter(Boolean).join('\n');if(content.omitted)message.readWarning='attachment';break;
  }
  case 'collabAgentToolCall':message.text=[label,text(item.tool),text(item.status)].filter(Boolean).join(' · ');break;
  case 'subAgentActivity':message.text=label??'';break;
  case 'webSearch':message.text=[label,text(item.query)].filter(Boolean).join(' · ');break;
  case 'enteredReviewMode':case 'exitedReviewMode':message.text=[label,text(item.review)].filter(Boolean).join('\n');break;
  case 'contextCompaction':message.role='tool';message.text=label??'';break;
  case 'imageView':message.text=label??'';message.readWarning='attachment';break;
  case 'sleep':case 'hookPrompt':message.text=label??'';break;
  case 'imageGeneration':return null; // Original image bytes are handled by images.ts.
  default:message.text='此类原生结果尚不能展示。';message.readWarning='unreadable';
 }
 return message;
}
