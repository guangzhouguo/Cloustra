import {z} from 'zod';
import type {ServerQuestionField} from '../../shared/agent-workbench.js';
const fieldSchema=z.object({type:z.enum(['string','number','integer','boolean']),title:z.string().optional(),description:z.string().optional(),minLength:z.number().int().nonnegative().optional(),maxLength:z.number().int().nonnegative().optional(),minimum:z.number().finite().optional(),maximum:z.number().finite().optional(),enum:z.array(z.string()).optional(),oneOf:z.array(z.object({const:z.string(),title:z.string().optional()}).strict()).optional(),default:z.union([z.string(),z.number(),z.boolean()]).optional()}).strict();
const formSchema=z.object({$schema:z.string().optional(),type:z.literal('object'),properties:z.record(z.string(),fieldSchema),required:z.array(z.string()).optional()}).strict();
/** Unsupported schema constraints fail closed; never silently discard validation. */
export function parseNativeForm(schema:unknown){
 const parsed=formSchema.parse(schema),required=new Set(parsed.required??[]);
 if([...required].some(k=>!Object.hasOwn(parsed.properties,k)))throw Error('原生表单缺少必填字段定义。');
 const fields:ServerQuestionField[]=Object.entries(parsed.properties).map(([id,v])=>({id,question:v.title??v.description??id,type:v.type,required:required.has(id),options:v.enum??v.oneOf?.map(o=>o.const)??[],minimum:v.minimum,maximum:v.maximum,minLength:v.minLength,maxLength:v.maxLength}));
 return {fields,read:(answers:Record<string,string>={})=>{
  if(Object.keys(answers).some(k=>!Object.hasOwn(parsed.properties,k)))throw Error('回答包含未请求的字段。');
  const content:Record<string,string|number|boolean>=Object.create(null);
  for(const field of fields){
   const value=answers[field.id];if(value===undefined||value===''){if(field.required)throw Error('请回答必填问题。');continue;}
   let converted:string|number|boolean=value;
   if(field.type==='boolean'){if(!['true','false'].includes(value))throw Error('请选择是或否。');converted=value==='true';}
   else if(field.type==='number'||field.type==='integer'){converted=Number(value);if(!value.trim()||!Number.isFinite(converted)||field.type==='integer'&&!Number.isSafeInteger(converted)||field.minimum!==undefined&&converted<field.minimum||field.maximum!==undefined&&converted>field.maximum)throw Error('数字不符合原生表单范围。');}
   else if(field.minLength!==undefined&&[...value].length<field.minLength||field.maxLength!==undefined&&[...value].length>field.maxLength||field.options.length&&!field.options.includes(value))throw Error('回答不符合原生表单选项或长度。');
   content[field.id]=converted;
  }
  return content;
 }};
}
