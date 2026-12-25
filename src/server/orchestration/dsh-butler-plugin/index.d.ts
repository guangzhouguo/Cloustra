import type {Context} from '@deepseek-ai/cordis';
import type {ObjectJsonSchema} from '@deepseek-ai/dsh-tools';
import '@deepseek-ai/dsh-system-prompt';

export declare const name: 'mac-butler-decision';
export declare const inject: string[];
export declare const PROTOCOL: 'mac-butler-decision-v1';
export declare const TOOL_NAME: 'mac_butler_decide';
export interface Config {
  protocol: typeof PROTOCOL;
  sessionId: string;
  phase: 'plan'|'review';
  decisionSchema: ObjectJsonSchema;
  files?:import('./file-tools.js').TaskFileEntry[];
}
export declare function apply(ctx: Context, config?: Config|Record<string,never>): ReturnType<Context['effect']>|undefined;
