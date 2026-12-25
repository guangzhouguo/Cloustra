import { codeFaultHook } from './code-fault.js';
// Private stdio MCP endpoint. Scope is supplied by the owning controller,
// never accepted from the model's arguments or an HTTP caller.
import { isAbsolute } from 'node:path';
import { OrchestrationStore } from './store.js';
import { orchestrationToolsForRun, callOrchestrationTool } from './tools.js';
import type { ToolScope } from './types.js';

const db = process.env.BUTLER_ORCHESTRATION_DB;
const runId = process.env.BUTLER_ORCHESTRATION_RUN;
const commandId = process.env.BUTLER_ORCHESTRATION_COMMAND;
const owner = process.env.BUTLER_ORCHESTRATION_OWNER;
const epoch = Number(process.env.BUTLER_ORCHESTRATION_EPOCH);
if (!db || !isAbsolute(db) || !runId || !commandId || !owner || !Number.isSafeInteger(epoch) || epoch < 1) {
  throw new Error('INVALID_MCP_SCOPE');
}
const store = new OrchestrationStore(db);
const role=process.env.BUTLER_ORCHESTRATION_ROLE==='worker'?'worker':'main';
const workflowMode=process.env.BUTLER_ORCHESTRATION_WORKFLOW_MODE==='reuse-v1'?'reuse-v1':undefined;
const receiptMode=process.env.BUTLER_ORCHESTRATION_RECEIPT_MODE==='compact-v1'?'compact-v1':undefined;
const scope: ToolScope = { runId, commandId, owner, epoch };
const faultHook=codeFaultHook(store,scope,db,role,process.env.BUTLER_ORCHESTRATION_CODE_FAULT);
const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
const reply = (id: string | number, result: unknown) => send({ jsonrpc: '2.0', id, result });
let buffer = Buffer.alloc(0);
let closed = false;
const close = () => {
  if (closed) return;
  closed = true;
  store.close();
};
process.stdin.on('data', (data: Buffer) => {
  if (closed) return;
  buffer = Buffer.concat([buffer, data]);
  if (buffer.length > 128 * 1024) { close(); process.exitCode = 1; process.stdin.destroy(); return; }
  while (!closed) {
    const newline = buffer.indexOf(10);
    if (newline < 0) break;
    const line = buffer.subarray(0, newline);
    buffer = buffer.subarray(newline + 1);
    let message: { id?: string | number; method?: string; params?: Record<string, unknown> };
    try { message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)); }
    catch { close(); process.stdin.destroy(); process.exitCode = 1; return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) continue;
    if (typeof message.id !== 'string' && typeof message.id !== 'number') continue;
    const { id, method, params } = message;
    if (method === 'initialize') {
      reply(id, {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
        capabilities: { tools: {} }, serverInfo: { name: 'butler-orchestrator', version: '0.1.0' },
      });
    } else if (method === 'ping') reply(id, {});
    else if (method === 'tools/list') reply(id, { tools: orchestrationToolsForRun(store.snapshot(runId).run,role,receiptMode,workflowMode) });
    else if (method === 'resources/list') reply(id, { resources: [] });
    else if (method === 'resources/templates/list') reply(id, { resourceTemplates: [] });
    else if (method === 'prompts/list') reply(id, { prompts: [] });
    else if (method === 'tools/call') {
      const name=String(params?.name??'');
      if(!orchestrationToolsForRun(store.snapshot(runId).run,role,receiptMode,workflowMode).some(t=>t.name===name))reply(id,{isError:true,content:[{type:'text',text:JSON.stringify({error:'UNKNOWN_TOOL'})}]});
      else reply(id, callOrchestrationTool(store, scope, name, params?.arguments,faultHook,receiptMode));
    } else send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }
});
process.stdin.on('end', close);
process.stdin.on('error', close);
process.stdout.on('error', close);
process.once('SIGTERM', () => { close(); process.stdin.destroy(); });
process.once('SIGINT', () => { close(); process.stdin.destroy(); });
