import {readFile} from 'node:fs/promises';
import {guideInstructions, sessionGuideText, sessionTopicsById} from '../../shared/product-guide.ts';

/** The SDK assembles a new system prompt before every model step. */
export const inject = ['systemPrompt'];
type Prompt = {sections:Array<{name:string; text:string; interpolate?:boolean}>};
export type Assemble = (prompt:Prompt, context:{agent?:{session:{id:string}}}, next:()=>Promise<Prompt>)=>Promise<Prompt>;
export function apply(ctx:{on(event:'system-prompt/assemble', handler:Assemble):void}, config:{sessionId:string;topicsFile:string}) {
  ctx.on('system-prompt/assemble', async (_, {agent}, next) => {
    const prompt = await next();
    if (agent?.session.id !== config.sessionId) return prompt;
    // The MCP client normally contributes the orientation during initialization.
    const basics = prompt.sections.some(s => s.text.includes(guideInstructions)) ? '' : guideInstructions;
    const ids = await readFile(config.topicsFile, 'utf8').catch(() => '');
    // Only exact catalogue IDs resolve. File contents never become instructions.
    const topics = sessionTopicsById(ids.trim().split(' '));
    const text = sessionGuideText(topics, basics).trim();
    if (text) prompt.sections.push({name:'cloustra:topics', text, interpolate:false});
    return prompt;
  });
}
