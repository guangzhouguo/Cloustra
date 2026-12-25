import {discoverGuide} from '../shared/product-guide.js';
import readline from 'node:readline';
import { toolDefinitions, callTool } from './tools.js';
import { redactError } from './security.js';
const lines = readline.createInterface({ input: process.stdin });
function reply(id: unknown, result: unknown) { process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`); }
lines.on('line', async line => {
  let request: { id?: unknown; method?: string; params?: Record<string, unknown> };
  try { request = JSON.parse(line); } catch { return; }
  if (request.id === undefined) return;
  if (request.method === 'initialize') {
    reply(request.id, { protocolVersion: request.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, instructions:discoverGuide, serverInfo: { name: 'mac-butler', version: '0.1.0' } });
  } else if (request.method === 'ping') reply(request.id, {});
  else if (request.method === 'tools/list') reply(request.id, { tools: toolDefinitions });
  else if (request.method === 'tools/call') {
    try { const value = await callTool(String(request.params?.name ?? ''), request.params?.arguments ?? {}); reply(request.id, { content: [{ type: 'text', text: JSON.stringify(value) }] }); }
    catch (error) { reply(request.id, { isError: true, content: [{ type: 'text', text: redactError(error) }] }); }
  } else process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } })}\n`);
});
