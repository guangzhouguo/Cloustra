import {z} from 'zod';

const agentPath=z.string().regex(/^\/root(?:\/[A-Za-z0-9_.-]+)*$/);
const report=z.object({
 type:z.literal('agent_message'),id:z.string().optional(),author:agentPath,recipient:agentPath,
 content:z.array(z.discriminatedUnion('type',[
  z.object({type:z.literal('input_text'),text:z.string()}).strict(),
  z.object({type:z.literal('encrypted_content'),encrypted_content:z.string().min(1)}).strict()
 ])).nonempty(),
 internal_chat_message_metadata_passthrough:z.object({
  turn_id:z.string().min(1),create_time:z.number().optional(),
  content_item_metadata:z.array(z.object({
   provenance:z.object({type:z.literal('tool'),namespace:z.literal('collaboration')}).strict()
  }).strict())
 }).strict()
}).strict();

/** Native collaboration reports contain a visible message and sometimes a
 * provider-only encrypted part. Only the visible text is portable. */
export function nativeCollaborationReport(item:unknown){
 const parsed=report.safeParse(item);
 if(!parsed.success)return null;
 const {author,recipient,content,internal_chat_message_metadata_passthrough:meta}=parsed.data;
 if(meta.content_item_metadata.length!==content.length)return null;
 const texts=content.flatMap(part=>part.type==='input_text'?[part.text]:[]);
 if(!texts.some(text=>text.trim()))return null;
 return {author,recipient,texts,turnId:meta.turn_id};
}
